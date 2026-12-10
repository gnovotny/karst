/**
 * The theme class a raw color class is close to, for KST_OFF_TOKEN_COLOR's note: the same utility
 * with a catalog theme color of its role (`bg-[#f6f5f0]` → `bg-background`). Values are the app
 * stylesheet's colors over its preset's (`readAppThemeV1`, `CATALOG_THEME_PALETTES`), in the mode
 * the app pins, else light. Built only when a note is.
 */
import { appStylesheetsV1, readAppThemeV1 } from "@karst/authoring-surface/app-stylesheet";
import { srgbaOf } from "@karst/authoring-surface/app-theme-contrast";
import { CATALOG_THEME_COLORS } from "@karst/catalog/theme-colors";
import { CATALOG_THEME_PALETTES } from "@karst/catalog/theme-palettes";
import { classRoleOf } from "@karst/style-engine/class-roles";
import { tailwindPaletteColorV1 } from "@karst/style-engine/tailwind-palette";

/** The OKLab distance (ΔEok) up to which a color is close to a theme color: about four just-noticeable steps. */
export const THEME_MATCH_DISTANCE_V1 = 0.08;

/** The destructive, status and tag colors, which only a tinted color matches. */
const ACCENT_TOKEN = /^(?:destructive|info|success|warning|error|tag-[a-z]+)(?:-foreground)?$/u;

/** Each color role's `CATALOG_THEME_COLORS` field; its page token wins whenever it is close. */
const FIELDS: Readonly<Record<string, "background" | "text" | "border">> = {
  "background-color": "background",
  "text-color": "text",
  "border-color": "border",
};

const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

/** Opaque encoded sRGB to OKLab (Björn Ottosson). */
function oklab(rgb: readonly number[]): readonly number[] {
  const [r, g, b] = rgb.map(linear) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/**
 * Whether an OKLab color is tinted: its chroma reaches 0.010 at full lightness, rising to 0.055 at
 * black, so a pale tint (`blue-50`, C 0.014 at L 0.97) is tinted and an off-white (`#f6f5f0`,
 * C 0.007) or a bluish near-black (`gray-800`, C 0.030 at L 0.28) is not.
 */
const tinted = ([l, a, b]: readonly number[]) => Math.hypot(a!, b!) >= 0.01 + 0.045 * (1 - l!);

/** The angle in degrees between two OKLab colors' hues. */
function hueGap([, a1, b1]: readonly number[], [, a2, b2]: readonly number[]): number {
  const gap = Math.abs(Math.atan2(b1!, a1!) - Math.atan2(b2!, a2!)) * (180 / Math.PI);
  return Math.min(gap, 360 - gap);
}

/**
 * Names the theme class close to a raw color class, or undefined; undefined itself when `files`
 * hold no single app stylesheet whose theme the catalog has and the scanner reads.
 */
export function themeColorMatcherV1(
  files: readonly { readonly path: string; readonly source: string }[],
): ((candidate: string) => string | undefined) | undefined {
  const sheets = appStylesheetsV1(files);
  let theme: ReturnType<typeof readAppThemeV1>;
  try {
    if (sheets.length !== 1) return undefined;
    theme = readAppThemeV1(sheets[0]!.source);
  } catch {
    return undefined;
  }
  const mode = theme.mode === "dark" ? "dark" : "light";
  const palette = CATALOG_THEME_PALETTES.get(theme.preset ?? "default")?.[mode];
  if (palette === undefined) return undefined;
  const own: Readonly<Record<string, string>> = theme[mode === "dark" ? "darkColors" : "colors"];
  // A token the sheet declares outside app.update's color rules (a hand-written `:root` or
  // `@theme` value) shows a color the theme state does not hold: it is never named.
  const declared = new Map<string, number>();
  const text = sheets[0]!.source.replace(/\/\*[\s\S]*?\*\//gu, "");
  for (const [, name] of text.matchAll(/--([\w-]+)\s*:/gu))
    declared.set(name!, (declared.get(name!) ?? 0) + 1);
  const handWritten = (token: string) =>
    declared.has(`color-${token}`) ||
    (declared.get(token) ?? 0) >
      Number(Object.hasOwn(theme.colors, token)) + Number(Object.hasOwn(theme.darkColors, token));
  const valueOf = (token: string) =>
    handWritten(token) ? "" : (own[token] ?? palette[token] ?? "");
  const page = srgbaOf(valueOf("background"));
  /** A color as OKLab, a translucent one drawn over the opaque page; undefined when unread. */
  const lab = (value: string | undefined) => {
    const c = srgbaOf(value ?? "");
    const under = c !== undefined && c[3] < 1 ? page : c;
    if (c === undefined || under === undefined || under[3] < 1) return undefined;
    return oklab([0, 1, 2].map((i) => c[i]! * c[3] + under[i]! * (1 - c[3])));
  };
  return (candidate) => {
    const role = classRoleOf(candidate);
    const field = role?.role === undefined ? undefined : FIELDS[role.role];
    if (role?.role === undefined || field === undefined) return undefined;
    const kind = role.color?.kind;
    const literal = role.value
      .slice(1, -1)
      .replace(/^color:/u, "")
      .replaceAll("_", " ");
    const rgba = srgbaOf(
      (kind === "palette"
        ? tailwindPaletteColorV1(role.value)
        : kind === "literal"
          ? literal
          : "") ?? "",
    );
    // A translucent color shows what lies under it, which no theme color stands for.
    if (rgba === undefined || rgba[3] < 1) return undefined;
    const target = oklab(rgba);
    const pageToken = field === "text" ? "foreground" : field;
    let best: [token: string, distance: number] | undefined;
    for (const row of Object.values(CATALOG_THEME_COLORS)) {
      const token = row[field];
      const color = token === undefined ? undefined : lab(valueOf(token));
      // A tinted color is close only to a tinted theme color of its hue (within 30°), a
      // near-neutral one only to a near-neutral surface or text color: a theme may make its
      // destructive near-black or its tag gray, and either means something else.
      if (token === undefined || color === undefined || tinted(color) !== tinted(target)) continue;
      if (tinted(target) ? hueGap(color, target) > 30 : ACCENT_TOKEN.test(token)) continue;
      const distance = Math.hypot(...color.map((v, i) => v - target[i]!));
      if (distance > THEME_MATCH_DISTANCE_V1) continue;
      if (token === pageToken && !tinted(target)) best = [token, -1];
      else if (best === undefined || distance < best[1]) best = [token, distance];
    }
    if (best === undefined) return undefined;
    const at = candidate.lastIndexOf(`${role.utility}-${role.value}`);
    return `${candidate.slice(0, at)}${role.utility}-${best[0]}${candidate.slice(at + role.utility.length + role.value.length + 1)}`;
  };
}
