/**
 * Catalog themes from tweakcn's presets (`packages/catalog/src/vendor/tweakcn`, Apache-2.0).
 *
 * Writes, for each preset, `packages/catalog/src/themes/<id>.css`, which a project imports as
 * `karst/catalog/themes/<id>.css` after `karst/catalog/theme.css`:
 *
 * - the latin `@font-face` rules of the Google Fonts families its font stacks name first, copied
 *   from the Google Fonts CSS2 API (woff2 on `fonts.gstatic.com`, the whole weight range of a
 *   variable family, else every upright weight); system and generic families, and families not on
 *   Google Fonts (`NO_FONT_RULE`), get none;
 * - `:root`: the theme's id as `--karst-theme`, which Helm reads to follow the app's theme, the
 *   light colors, `--radius`, the three font stacks and the light shadow scale;
 * - `.dark, [data-kb-theme="dark"]`: the dark colors and the dark shadow scale.
 *
 * Values are tweakcn's, after its preset merge: the defaults fill what a preset omits, and the
 * light values fill what its dark side omits; `PAGE_TEXT_CONTRAST` then changes one color in the
 * modes whose page text misses 4.5:1. The font stacks and radius come from the light side,
 * as tweakcn applies them; multi-word families in a stack are quoted (`quotedStack`). `spacing` and
 * `letter-spacing` are not carried. The rules are unlayered,
 * so they win over the catalog theme's `@layer theme` values.
 *
 * It also writes `packages/catalog/src/themes.gen.ts`, the ordered theme list with swatches and
 * each theme's look in words (`catalog-theme-look.mts`), and `theme-palettes.gen.ts`, every theme's
 * color variables in both modes, the catalog theme's (`src/theme.css`) as `default`, which
 * `app.update`'s contrast check and KST_OFF_TOKEN_COLOR's theme match read. Each row also holds
 * the status and tag colors, which only `src/theme.css` sets.
 *
 * Fonts: the `@font-face` rules of a family come from the checked-in theme files that already hold
 * it; only a family no file holds (or every family, with `--refresh-fonts`) is fetched. `--check`
 * never fetches: it regenerates from the vendored presets and the checked-in font rules and fails
 * when any output differs or a family has no rules.
 *
 * Usage: pnpm exec tsx scripts/gen-catalog-themes.mts [--check] [--refresh-fonts] [--out <dir>]
 * (`--out` replaces `packages/catalog/src` as the directory holding `themes/` and `themes.gen.ts`.)
 */
import { existsSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

import { catalogThemeLook } from "./catalog-theme-look.mts";
import { writeFileIfChanged } from "./write-if-changed.mjs";

const REPO = fileURLToPath(new URL("../", import.meta.url));
const CATALOG_SOURCE = join(REPO, "packages/catalog/src");
const PRESETS = join(CATALOG_SOURCE, "vendor/tweakcn/theme-presets.ts");
const GENERATOR = "scripts/gen-catalog-themes.mts";

/** Parody names for the product-named presets (docs/specs/styling.md#catalog-css). */
const RENAMES: Readonly<Record<string, readonly [id: string, label: string]>> = {
  twitter: ["titter", "Titter"],
  supabase: ["soupabase", "Soupabase"],
  vercel: ["vercool", "Vercool"],
  claude: ["clawed", "Clawed"],
  "t3-chat": ["tea-tree-chat", "Tea Tree Chat"],
};

/**
 * Karst's changes to tweakcn's colors, by theme id and mode, applied after the preset merge: page
 * text must read at 4.5:1 on the page, `card`, `popover` and `muted` (`APP_CONTRAST_PAIRS_V1`,
 * `@karst/authoring-surface`), which these modes miss. Each moves only the OKLCH lightness of one
 * color, hue and chroma kept, by the least step that clears every such pair: `muted-foreground`
 * away from its surfaces, except retro-arcade's dark `muted`, nearer the page, since its
 * `muted-foreground` is already its `foreground`.
 */
const PAGE_TEXT_CONTRAST: Readonly<Record<string, Readonly<{ light?: Styles; dark?: Styles }>>> = {
  "amethyst-haze": { light: { "muted-foreground": "#605d75" } },
  bubblegum: { light: { "muted-foreground": "#5f5f5f" } },
  candyland: { light: { "muted-foreground": "#5e5e5e" }, dark: { "muted-foreground": "#b1b1b1" } },
  catppuccin: { light: { "muted-foreground": "#56586d" }, dark: { "muted-foreground": "#afb6d1" } },
  clawed: { light: { "muted-foreground": "#6a6964" } },
  claymorphism: { light: { "muted-foreground": "#606775" } },
  "clean-slate": { light: { "muted-foreground": "#69707e" } },
  "cosmic-night": { light: { "muted-foreground": "#6b6b89" } },
  cyberpunk: { dark: { "muted-foreground": "#8186a8" } },
  darkmatter: { light: { "muted-foreground": "#69707e" }, dark: { "muted-foreground": "#898989" } },
  "doom-64": { light: { "muted-foreground": "#434343" } },
  graphite: { light: { "muted-foreground": "#5f5f5f" }, dark: { "muted-foreground": "#919191" } },
  "kodama-grove": {
    light: { "muted-foreground": "#65564b" },
    dark: { "muted-foreground": "#b8b0a6" },
  },
  "midnight-bloom": {
    light: { "muted-foreground": "#515151" },
    dark: { "muted-foreground": "#b1b1b1" },
  },
  "mocha-mousse": {
    light: { "muted-foreground": "#724f44" },
    dark: { "muted-foreground": "#cdb2a2" },
  },
  mono: { light: { "muted-foreground": "#707070" } },
  "northern-lights": {
    light: { "muted-foreground": "#5e5e5e" },
    dark: { "muted-foreground": "#b1b1b1" },
  },
  notebook: { dark: { "muted-foreground": "#b2b2b2" } },
  "ocean-breeze": {
    light: { "muted-foreground": "#69707e" },
    dark: { "muted-foreground": "#888f9e" },
  },
  "pastel-dreams": { light: { "muted-foreground": "#646b79" } },
  perpetuity: { light: { "muted-foreground": "#397175" } },
  "quantum-rose": { light: { "muted-foreground": "#b7397b" } },
  "retro-arcade": { dark: { muted: "#253940" } },
  "sage-garden": { light: { "muted-foreground": "#606775" } },
  "solar-dusk": { light: { "muted-foreground": "#6f6863" } },
  "starry-night": { dark: { "muted-foreground": "#7e8da6" } },
  "sunset-horizon": { light: { "muted-foreground": "#756e69" } },
  tangerine: { light: { "muted-foreground": "#646a78" } },
  titter: { dark: { "muted-foreground": "#7d8185" } },
  "vintage-paper": { light: { "muted-foreground": "#766450" } },
};

/** First families that get no `@font-face`: system fonts, and families not on Google Fonts. */
const NO_FONT_RULE: ReadonlySet<string> = new Set([
  "Georgia",
  "Menlo",
  "Times New Roman",
  "Courier New",
  "Signifier",
]);

/** A modern browser's User-Agent: the CSS2 API serves woff2 only to browsers that take it. */
const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

type Styles = Readonly<Record<string, string>>;
type Preset = Readonly<{ label: string; styles: { light?: Styles; dark?: Styles } }>;

// tweakcn config/theme.ts (a3b47b37), verbatim values.
const DEFAULT_FONT_SANS =
  "ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, 'Noto Sans', sans-serif, 'Apple Color Emoji', 'Segoe UI Emoji', 'Segoe UI Symbol', 'Noto Color Emoji'";
const DEFAULT_FONT_SERIF = 'ui-serif, Georgia, Cambria, "Times New Roman", Times, serif';
const DEFAULT_FONT_MONO =
  'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';
const defaultLightThemeStyles: Styles = {
  background: "oklch(1 0 0)",
  foreground: "oklch(0.145 0 0)",
  card: "oklch(1 0 0)",
  "card-foreground": "oklch(0.145 0 0)",
  popover: "oklch(1 0 0)",
  "popover-foreground": "oklch(0.145 0 0)",
  primary: "oklch(0.205 0 0)",
  "primary-foreground": "oklch(0.985 0 0)",
  secondary: "oklch(0.97 0 0)",
  "secondary-foreground": "oklch(0.205 0 0)",
  muted: "oklch(0.97 0 0)",
  "muted-foreground": "oklch(0.556 0 0)",
  accent: "oklch(0.97 0 0)",
  "accent-foreground": "oklch(0.205 0 0)",
  destructive: "oklch(0.577 0.245 27.325)",
  "destructive-foreground": "oklch(1 0 0)",
  border: "oklch(0.922 0 0)",
  input: "oklch(0.922 0 0)",
  ring: "oklch(0.708 0 0)",
  "chart-1": "oklch(0.81 0.10 252)",
  "chart-2": "oklch(0.62 0.19 260)",
  "chart-3": "oklch(0.55 0.22 263)",
  "chart-4": "oklch(0.49 0.22 264)",
  "chart-5": "oklch(0.42 0.18 266)",
  radius: "0.625rem",
  sidebar: "oklch(0.985 0 0)",
  "sidebar-foreground": "oklch(0.145 0 0)",
  "sidebar-primary": "oklch(0.205 0 0)",
  "sidebar-primary-foreground": "oklch(0.985 0 0)",
  "sidebar-accent": "oklch(0.97 0 0)",
  "sidebar-accent-foreground": "oklch(0.205 0 0)",
  "sidebar-border": "oklch(0.922 0 0)",
  "sidebar-ring": "oklch(0.708 0 0)",
  "font-sans": DEFAULT_FONT_SANS,
  "font-serif": DEFAULT_FONT_SERIF,
  "font-mono": DEFAULT_FONT_MONO,

  "shadow-color": "oklch(0 0 0)",
  "shadow-opacity": "0.1",
  "shadow-blur": "3px",
  "shadow-spread": "0px",
  "shadow-offset-x": "0",
  "shadow-offset-y": "1px",

  "letter-spacing": "0em",
  spacing: "0.25rem",
};
const defaultDarkThemeStyles: Styles = {
  ...defaultLightThemeStyles,
  background: "oklch(0.145 0 0)",
  foreground: "oklch(0.985 0 0)",
  card: "oklch(0.205 0 0)",
  "card-foreground": "oklch(0.985 0 0)",
  popover: "oklch(0.269 0 0)",
  "popover-foreground": "oklch(0.985 0 0)",
  primary: "oklch(0.922 0 0)",
  "primary-foreground": "oklch(0.205 0 0)",
  secondary: "oklch(0.269 0 0)",
  "secondary-foreground": "oklch(0.985 0 0)",
  muted: "oklch(0.269 0 0)",
  "muted-foreground": "oklch(0.708 0 0)",
  accent: "oklch(0.371 0 0)",
  "accent-foreground": "oklch(0.985 0 0)",
  destructive: "oklch(0.704 0.191 22.216)",
  "destructive-foreground": "oklch(0.985 0 0)",
  border: "oklch(0.275 0 0)",
  input: "oklch(0.325 0 0)",
  ring: "oklch(0.556 0 0)",
  "chart-1": "oklch(0.81 0.10 252)",
  "chart-2": "oklch(0.62 0.19 260)",
  "chart-3": "oklch(0.55 0.22 263)",
  "chart-4": "oklch(0.49 0.22 264)",
  "chart-5": "oklch(0.42 0.18 266)",
  radius: "0.625rem",
  sidebar: "oklch(0.205 0 0)",
  "sidebar-foreground": "oklch(0.985 0 0)",
  "sidebar-primary": "oklch(0.488 0.243 264.376)",
  "sidebar-primary-foreground": "oklch(0.985 0 0)",
  "sidebar-accent": "oklch(0.269 0 0)",
  "sidebar-accent-foreground": "oklch(0.985 0 0)",
  "sidebar-border": "oklch(0.275 0 0)",
  "sidebar-ring": "oklch(0.439 0 0)",

  "shadow-color": "oklch(0 0 0)",

  "letter-spacing": "0em",
  spacing: "0.25rem",
};

/** tweakcn utils/theme-preset-helper.ts `mergePresetWithDefaults` (a3b47b37). */
function mergePresetWithDefaults(presetStyles: Preset["styles"]): { light: Styles; dark: Styles } {
  return {
    light: { ...defaultLightThemeStyles, ...presetStyles.light },
    dark: {
      ...defaultDarkThemeStyles,
      ...presetStyles.light,
      ...presetStyles.dark,
    },
  };
}

/** The color names in tweakcn's generated theme code (`utils/theme-style-generator.ts`). */
const COLOR_KEYS = [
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
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
  "sidebar",
  "sidebar-foreground",
  "sidebar-primary",
  "sidebar-primary-foreground",
  "sidebar-accent",
  "sidebar-accent-foreground",
  "sidebar-border",
  "sidebar-ring",
] as const;
const FONT_KEYS = ["font-sans", "font-serif", "font-mono"] as const;
const SWATCH_KEYS = [
  "background",
  "foreground",
  "primary",
  "accent",
  "secondary",
  "border",
] as const;

// tweakcn utils/fonts/index.ts (a3b47b37): SYSTEM_FONTS and extractFontFamily, verbatim.
const SYSTEM_FONTS = [
  "ui-sans-serif",
  "ui-serif",
  "ui-monospace",
  "system-ui",
  "sans-serif",
  "serif",
  "monospace",
  "cursive",
  "fantasy",
];
function extractFontFamily(fontFamilyValue: string): string | null {
  if (!fontFamilyValue) return null;
  const firstFont = fontFamilyValue.split(",")[0]!.trim();
  const cleanFont = firstFont.replace(/['"]/g, "");
  if (SYSTEM_FONTS.includes(cleanFont.toLowerCase())) return null;
  return cleanFont;
}

/**
 * tweakcn `colorFormatter(value, "hsl", "3")` (utils/color-converter.ts, a3b47b37) for the color
 * syntaxes the presets' and defaults' shadow colors use: culori's parse, its RGB-to-HSL conversion
 * and `formatNumber`. Alpha is dropped, as culori's `hsl` formatting there drops it.
 */
function shadowColorHsl(value: string): string {
  const formatNumber = (num?: number) => {
    if (!num) return "0";
    return num % 1 === 0 ? num : num.toFixed(4);
  };
  const format = (h: number | undefined, s: number, l: number) =>
    `${formatNumber(h)} ${formatNumber(s * 100)}% ${formatNumber(l * 100)}%`;
  const text = value.trim();
  const hsl = /^hsla?\(\s*([\d.]+)\s+([\d.]+)%\s+([\d.]+)%\s*(?:\/\s*[\d.]+%?\s*)?\)$/u.exec(text);
  if (hsl !== null) return format(Number(hsl[1]), Number(hsl[2]) / 100, Number(hsl[3]) / 100);
  let rgb: [number, number, number] | undefined;
  const hex = /^#([0-9a-f]{6})$/iu.exec(text);
  if (hex !== null) {
    const n = Number.parseInt(hex[1]!, 16);
    rgb = [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }
  const rgba = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*[\d.]+\s*)?\)$/u.exec(text);
  if (rgba !== null) rgb = [Number(rgba[1]) / 255, Number(rgba[2]) / 255, Number(rgba[3]) / 255];
  // Only a zero-lightness OKLCH color (the defaults' black) is converted; others would need culori.
  if (/^oklch\(\s*0\s+[\d.]+\s+[\d.]+\s*\)$/u.test(text)) rgb = [0, 0, 0];
  if (rgb === undefined) throw new Error(`${GENERATOR}: unsupported shadow color ${value}`);
  // culori convertRgbToHsl.
  const [r, g, b] = rgb;
  const M = Math.max(r, g, b);
  const m = Math.min(r, g, b);
  const s = M === m ? 0 : (M - m) / (1 - Math.abs(M + m - 1));
  const l = 0.5 * (M + m);
  const h =
    M - m === 0
      ? undefined
      : (M === r
          ? (g - b) / (M - m) + Number(g < b) * 6
          : M === g
            ? (b - r) / (M - m) + 2
            : (r - g) / (M - m) + 4) * 60;
  return format(h, s, l);
}

/** tweakcn utils/shadows.ts `getShadowMap` (a3b47b37), over already merged styles. */
function getShadowMap(styles: Styles): Record<string, string> {
  const shadowColor = styles["shadow-color"]!;
  const hsl = shadowColorHsl(shadowColor);
  const offsetX = styles["shadow-offset-x"];
  const offsetY = styles["shadow-offset-y"];
  const blur = styles["shadow-blur"];
  const spread = styles["shadow-spread"];
  const opacity = parseFloat(styles["shadow-opacity"]!);
  const color = (opacityMultiplier: number) =>
    `hsl(${hsl} / ${(opacity * opacityMultiplier).toFixed(2)})`;

  const secondLayer = (fixedOffsetY: string, fixedBlur: string): string => {
    const offsetX2 = offsetX;
    const offsetY2 = fixedOffsetY;
    const blur2 = fixedBlur;
    const spread2 = (parseFloat(spread?.replace("px", "") ?? "0") - 1).toString() + "px";
    const color2 = color(1.0);
    return `${offsetX2} ${offsetY2} ${blur2} ${spread2} ${color2}`;
  };

  return {
    "shadow-2xs": `${offsetX} ${offsetY} ${blur} ${spread} ${color(0.5)}`,
    "shadow-xs": `${offsetX} ${offsetY} ${blur} ${spread} ${color(0.5)}`,
    "shadow-sm": `${offsetX} ${offsetY} ${blur} ${spread} ${color(1.0)}, ${secondLayer("1px", "2px")}`,
    shadow: `${offsetX} ${offsetY} ${blur} ${spread} ${color(1.0)}, ${secondLayer("1px", "2px")}`,
    "shadow-md": `${offsetX} ${offsetY} ${blur} ${spread} ${color(1.0)}, ${secondLayer("2px", "4px")}`,
    "shadow-lg": `${offsetX} ${offsetY} ${blur} ${spread} ${color(1.0)}, ${secondLayer("4px", "6px")}`,
    "shadow-xl": `${offsetX} ${offsetY} ${blur} ${spread} ${color(1.0)}, ${secondLayer("8px", "10px")}`,
    "shadow-2xl": `${offsetX} ${offsetY} ${blur} ${spread} ${color(2.5)}`,
  };
}

/** The vendored presets, read as data: the object literal `defaultPresets` is assigned. */
function readPresets(): Record<string, Preset> {
  const text = readFileSync(PRESETS, "utf8");
  const head = "export const defaultPresets: Record<string, ThemePreset> = ";
  const start = text.indexOf(head);
  if (start === -1) throw new Error(`${GENERATOR}: ${PRESETS} has no ${head.trim()}`);
  const literal = text
    .slice(start + head.length)
    .trim()
    .replace(/;$/u, "");
  return runInNewContext(`(${literal})`, Object.create(null)) as Record<string, Preset>;
}

export interface Theme {
  readonly id: string;
  readonly label: string;
  readonly light: Styles;
  readonly dark: Styles;
  /** The first families of the light font stacks that get `@font-face` rules, in stack order. */
  readonly families: readonly string[];
}

function themes(): Theme[] {
  const listed = Object.entries(readPresets()).map(([upstreamId, preset]) => {
    const [id, label] = RENAMES[upstreamId] ?? [upstreamId, preset.label];
    const merged = mergePresetWithDefaults(preset.styles);
    const light = { ...merged.light, ...PAGE_TEXT_CONTRAST[id]?.light };
    const dark = { ...merged.dark, ...PAGE_TEXT_CONTRAST[id]?.dark };
    const families = [
      ...new Set(
        FONT_KEYS.map((key) => extractFontFamily(light[key]!)).filter(
          (family): family is string => family !== null && !NO_FONT_RULE.has(family),
        ),
      ),
    ];
    return { id, label, light, dark, families };
  });
  const ids = new Set(listed.map((theme) => theme.id));
  const stale = Object.keys(PAGE_TEXT_CONTRAST).filter((id) => !ids.has(id));
  if (stale.length > 0)
    throw new Error(`${GENERATOR}: PAGE_TEXT_CONTRAST names no theme: ${stale.join(", ")}`);
  return listed;
}

/** One `@font-face` block of the CSS2 API's answer, with its subset comment. */
const FONT_FACE_BLOCK = /\/\* ([a-z0-9-]+) \*\/\n(@font-face \{\n[^}]*\})/gu;
const FONT_FACE_FAMILY = /^ {2}font-family: '([^']+)';$/mu;
const FONT_FACE_SRC =
  /^ {2}src: url\((https:\/\/fonts\.gstatic\.com\/[^)\s'"]+\.woff2)\) format\('woff2'\);$/mu;

/** The latin blocks of a CSS text, by family, each block validated. */
function latinBlocksByFamily(css: string): Map<string, string[]> {
  const byFamily = new Map<string, string[]>();
  for (const [, subset, block] of css.matchAll(FONT_FACE_BLOCK)) {
    if (subset !== "latin") continue;
    const family = FONT_FACE_FAMILY.exec(block!)?.[1];
    if (family === undefined || !FONT_FACE_SRC.test(block!) || /local\(/u.test(block!)) {
      throw new Error(`${GENERATOR}: unexpected @font-face block:\n${block}`);
    }
    const blocks = byFamily.get(family) ?? [];
    blocks.push(`/* latin */\n${block}`);
    byFamily.set(family, blocks);
  }
  return byFamily;
}

/** The font rules the checked-in theme files hold, by family. */
function checkedInFontRules(themesDir: string): Map<string, string> {
  const rules = new Map<string, string>();
  if (!existsSync(themesDir)) return rules;
  for (const name of readdirSync(themesDir).filter((file) => file.endsWith(".css"))) {
    for (const [family, blocks] of latinBlocksByFamily(readFileSync(join(themesDir, name), "utf8")))
      rules.set(family, blocks.join("\n"));
  }
  return rules;
}

interface GoogleFamily {
  readonly family: string;
  readonly axes: readonly Readonly<{ tag: string; min: number; max: number }>[];
  readonly fonts: Readonly<Record<string, unknown>>;
}

/** The CSS2 API family parameter: a variable family's weight range, else its upright weights. */
function familyQuery(metadata: GoogleFamily): string {
  const name = metadata.family.replaceAll(" ", "+");
  const weight = metadata.axes.find((axis) => axis.tag === "wght");
  if (weight !== undefined) return `${name}:wght@${weight.min}..${weight.max}`;
  const upright = Object.keys(metadata.fonts)
    .filter((style) => /^\d+$/u.test(style))
    .map(Number)
    .sort((a, b) => a - b);
  return upright.length === 1 && upright[0] === 400 ? name : `${name}:wght@${upright.join(";")}`;
}

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, { headers: { "user-agent": USER_AGENT } });
  if (!response.ok) throw new Error(`${GENERATOR}: ${url} answered ${response.status}`);
  return response.text();
}

/** The latin `@font-face` rules of `families` from Google Fonts. */
async function fetchFontRules(families: readonly string[]): Promise<Map<string, string>> {
  const metadata = JSON.parse(await fetchText("https://fonts.google.com/metadata/fonts")) as {
    familyMetadataList: GoogleFamily[];
  };
  const rules = new Map<string, string>();
  for (const family of families) {
    const entry = metadata.familyMetadataList.find((row) => row.family === family);
    if (entry === undefined) {
      throw new Error(
        `${GENERATOR}: ${family} is not on Google Fonts; add it to NO_FONT_RULE if no rule is right`,
      );
    }
    const css = await fetchText(
      `https://fonts.googleapis.com/css2?family=${familyQuery(entry)}&display=swap`,
    );
    const blocks = latinBlocksByFamily(css).get(family);
    if (blocks === undefined) throw new Error(`${GENERATOR}: no latin @font-face for ${family}`);
    rules.set(family, blocks.join("\n"));
  }
  return rules;
}

/**
 * A font stack with each unquoted multi-word family quoted. tweakcn writes them bare, and a bare
 * name with a numeric word (`Source Serif 4`) makes the whole `font-family` invalid.
 */
function quotedStack(stack: string): string {
  return stack
    .split(",")
    .map((part) => part.trim())
    .map((family) => (/^['"]/u.test(family) || !/\s/u.test(family) ? family : `"${family}"`))
    .join(", ");
}

function declarations(entries: readonly (readonly [string, string])[]): string {
  return entries.map(([name, value]) => `  --${name}: ${value};`).join("\n");
}

function themeCss(theme: Theme, fontRules: ReadonlyMap<string, string>): string {
  const fonts = theme.families.map((family) => `${fontRules.get(family)!}\n\n`).join("");
  const colors = (styles: Styles) => COLOR_KEYS.map((key) => [key, styles[key]!] as const);
  const shadows = (styles: Styles) => Object.entries(getShadowMap(styles));
  return `/* Catalog theme "${theme.label}", generated by ${GENERATOR} from tweakcn's presets
   (Apache-2.0, packages/catalog/src/vendor/tweakcn). Do not edit. */

${fonts}:root {
  --karst-theme: ${theme.id};

${declarations(colors(theme.light))}

${declarations([["radius", theme.light.radius!], ...FONT_KEYS.map((key) => [key, quotedStack(theme.light[key]!)] as const)])}

${declarations(shadows(theme.light))}
}

.dark,
[data-kb-theme="dark"] {
${declarations(colors(theme.dark))}

${declarations(shadows(theme.dark))}
}
`;
}

/** The color variables `app.update` sets: tweakcn's without the chart colors. */
const THEME_COLOR_KEYS = COLOR_KEYS.filter((key) => !key.startsWith("chart-"));
/** The status and tag colors: `src/theme.css` sets them and no catalog theme overrides them. */
const STATUS_COLOR_KEY = /^(?:info|success|warning|error|tag-[a-z]+)(?:-foreground)?$/u;

/** The catalog theme's own colors, from `src/theme.css`'s `:root` and its dark rule. */
function defaultThemeColors(): { light: Styles; dark: Styles } {
  const css = readFileSync(join(CATALOG_SOURCE, "theme.css"), "utf8");
  const block = (selector: RegExp) => {
    const match = selector.exec(css);
    if (match === null) throw new Error(`${GENERATOR}: src/theme.css has no ${selector.source}`);
    const body = css.slice(match.index + match[0].length, css.indexOf("}", match.index));
    const declared = new Map(
      [...body.matchAll(/--([a-z0-9-]+):\s*([^;]+);/gu)].map(([, name, value]) => [
        name!,
        value!.trim(),
      ]),
    );
    return Object.fromEntries([
      ...THEME_COLOR_KEYS.map((key) => {
        const value = declared.get(key);
        if (value === undefined) throw new Error(`${GENERATOR}: src/theme.css sets no --${key}`);
        return [key, value];
      }),
      ...[...declared].filter(([key]) => STATUS_COLOR_KEY.test(key)),
    ]);
  };
  return {
    light: block(/^:root \{/mu),
    dark: block(/^\.dark,\n\[data-kb-theme="dark"\] \{/mu),
  };
}

function themePalettes(all: readonly Theme[]): string {
  const defaults = defaultThemeColors();
  const colors = (styles: Styles, mode: "light" | "dark") =>
    Object.fromEntries([
      ...THEME_COLOR_KEYS.map((key) => [key, styles[key]!]),
      ...Object.entries(defaults[mode]).filter(([key]) => STATUS_COLOR_KEY.test(key)),
    ]);
  const rows = [
    ["default", defaults] as const,
    ...all.map((theme) => [theme.id, { light: theme.light, dark: theme.dark }] as const),
  ].map(([id, { light, dark }]) =>
    JSON.stringify([id, { light: colors(light, "light"), dark: colors(dark, "dark") }]),
  );
  return `// Generated by ${GENERATOR}; do not edit.

/** A theme's color variables in one mode, by name without \`--\`. */
export type CatalogThemePaletteV1 = Readonly<Record<string, string>>;

/**
 * Each theme's color variables in both modes: \`default\`, the catalog theme (\`theme.css\`), then
 * every catalog theme by id.
 */
export const CATALOG_THEME_PALETTES: ReadonlyMap<
  string,
  Readonly<{ light: CatalogThemePaletteV1; dark: CatalogThemePaletteV1 }>
> = new Map([
${rows.map((row) => `  ${row},`).join("\n")}
]);
`;
}

function themeList(all: readonly Theme[]): string {
  const swatches = (styles: Styles) =>
    Object.fromEntries(SWATCH_KEYS.map((key) => [key, styles[key]!]));
  const rows = all.map((theme) =>
    JSON.stringify({
      id: theme.id,
      label: theme.label,
      swatches: { light: swatches(theme.light), dark: swatches(theme.dark) },
      look: catalogThemeLook(theme),
    }),
  );
  return `// Generated by ${GENERATOR}; do not edit.

/** The colors a theme picker shows for one mode. */
export interface CatalogThemeSwatchesV1 {
${SWATCH_KEYS.map((key) => `  readonly ${key}: string;`).join("\n")}
}

/** A catalog theme: \`karst/catalog/themes/<id>.css\`. */
export interface CatalogThemeV1 {
  readonly id: string;
  readonly label: string;
  readonly swatches: Readonly<{ light: CatalogThemeSwatchesV1; dark: CatalogThemeSwatchesV1 }>;
  /** The theme's look in words, for a reader who cannot see it (\`scripts/catalog-theme-look.mts\`). */
  readonly look: string;
}

/** The catalog themes, in tweakcn's preset order. */
export const CATALOG_THEMES: readonly CatalogThemeV1[] = [
${rows.map((row) => `  ${row},`).join("\n")}
];
`;
}

async function main(argv: readonly string[]): Promise<number> {
  const check = argv.includes("--check");
  const refresh = argv.includes("--refresh-fonts");
  const outIndex = argv.indexOf("--out");
  const out = outIndex === -1 ? CATALOG_SOURCE : resolve(argv[outIndex + 1] ?? "");
  const known = new Set(["--check", "--refresh-fonts", "--out"]);
  if (
    argv.some((arg, index) => !known.has(arg) && index !== outIndex + 1) ||
    (check && refresh) ||
    (outIndex !== -1 && argv[outIndex + 1] === undefined)
  ) {
    console.error(
      `usage: pnpm exec tsx ${GENERATOR} [--check | --refresh-fonts] [--out <catalog src dir>]`,
    );
    return 2;
  }
  const themesDir = join(out, "themes");
  const all = themes();
  const families = [...new Set(all.flatMap((theme) => theme.families))].sort();
  const fontRules = refresh ? new Map<string, string>() : checkedInFontRules(themesDir);
  const missing = families.filter((family) => !fontRules.has(family));
  if (missing.length > 0) {
    if (check) {
      console.error(`catalog themes are stale: no @font-face rules for ${missing.join(", ")}`);
      return 1;
    }
    for (const [family, rules] of await fetchFontRules(missing)) fontRules.set(family, rules);
  }
  const outputs = new Map<string, string>([
    ...all.map(
      (theme) => [join(themesDir, `${theme.id}.css`), themeCss(theme, fontRules)] as const,
    ),
    [join(out, "themes.gen.ts"), themeList(all)],
    [join(out, "theme-palettes.gen.ts"), themePalettes(all)],
  ]);
  const extra = existsSync(themesDir)
    ? readdirSync(themesDir)
        .map((name) => join(themesDir, name))
        .filter((path) => !outputs.has(path))
    : [];
  if (check) {
    const stale = [
      ...[...outputs].filter(
        ([path, text]) => !existsSync(path) || readFileSync(path, "utf8") !== text,
      ),
    ].map(([path]) => path);
    if (stale.length > 0 || extra.length > 0) {
      console.error(
        `catalog themes are stale: ${[...stale, ...extra].join(", ")}\nRun pnpm exec tsx ${GENERATOR}.`,
      );
      return 1;
    }
    console.log(`catalog themes up to date (${all.length} themes)`);
    return 0;
  }
  for (const path of extra) unlinkSync(path);
  for (const [path, text] of outputs) writeFileIfChanged(path, text);
  console.log(`catalog themes generated (${all.length} themes, ${families.length} font families)`);
  return 0;
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
