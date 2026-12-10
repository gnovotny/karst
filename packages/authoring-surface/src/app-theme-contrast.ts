/**
 * The contrast check `app.update` runs on the theme it writes: each background and text pair
 * (`APP_CONTRAST_PAIRS_V1`) of the resulting theme, the preset's colors with the app's overrides
 * over them, measured as WCAG 2 contrast in each mode. A pair under 4.5:1 that holds one of the
 * app's own colors and that the entry touched is reported; the write still saves
 * (KST_APP_THEME_LOW_CONTRAST, a notice).
 */
import { CATALOG_THEME_PALETTES } from "@karst/catalog/theme-palettes";

/**
 * The pairs checked, background first: text in the second color on the first. Besides each
 * surface's own `-foreground`, page subtitles put `muted-foreground` on the page, and catalog parts
 * and Helm draw page text on `card` and `popover` (the outline Button, a card or popover
 * description, a menu label, Helm's turn cards). The Tabs list is `muted-foreground` on `muted`.
 */
export const APP_CONTRAST_PAIRS_V1 = Object.freeze([
  ["background", "foreground"],
  ["background", "muted-foreground"],
  ["card", "card-foreground"],
  ["card", "foreground"],
  ["card", "muted-foreground"],
  ["popover", "popover-foreground"],
  ["popover", "foreground"],
  ["popover", "muted-foreground"],
  ["muted", "muted-foreground"],
  ["primary", "primary-foreground"],
  ["secondary", "secondary-foreground"],
  ["accent", "accent-foreground"],
  ["destructive", "destructive-foreground"],
  ["sidebar", "sidebar-foreground"],
  ["sidebar-primary", "sidebar-primary-foreground"],
  ["sidebar-accent", "sidebar-accent-foreground"],
] as const);

/** WCAG AA for normal text. */
export const APP_CONTRAST_MINIMUM_V1 = 4.5;

/**
 * One pair under the minimum. `ratio` is rounded down to two decimals, so it never reads as passing.
 * `move` is the color the repair changes: `background` for page text (`foreground`,
 * `muted-foreground`) on a `card` or `popover` the app set when that text reads on the page, since
 * a surface nearer the page then clears it; `foreground` otherwise (the text fails on the page
 * too, the surface is the preset's, or the pair is not page text on a surface).
 */
export type AppLowContrastV1 = Readonly<{
  mode: "light" | "dark";
  background: string;
  foreground: string;
  ratio: number;
  move: "background" | "foreground";
}>;

type Rgba = readonly [r: number, g: number, b: number, alpha: number];

const NUMBER = String.raw`[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?`;
const PART = new RegExp(String.raw`^(${NUMBER})(%|deg|rad|grad|turn)?$`, "iu");

/** A component as a number: a percentage scaled by `percent`, an angle in degrees, `none` 0. */
function component(text: string, percent: number): number | undefined {
  if (text.toLowerCase() === "none") return 0;
  const match = PART.exec(text);
  if (match === null) return undefined;
  const value = Number(match[1]);
  const unit = match[2]?.toLowerCase();
  if (unit === "%") return (value / 100) * percent;
  if (unit === "rad") return (value * 180) / Math.PI;
  if (unit === "grad") return value * 0.9;
  if (unit === "turn") return value * 360;
  return value;
}

/** sRGB in 0..1 to linear light, and back. */
const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const fromLinear = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

/** OKLab to linear sRGB (Björn Ottosson). */
function oklabToLinear(l: number, a: number, b: number): [number, number, number] {
  const [x, y, z] = [
    l + 0.3963377774 * a + 0.2158037573 * b,
    l - 0.1055613458 * a - 0.0638541728 * b,
    l - 0.0894841775 * a - 1.291485548 * b,
  ].map((v) => v ** 3) as [number, number, number];
  return [
    4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z,
    -1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z,
    -0.0041960863 * x - 0.7034186147 * y + 1.707614701 * z,
  ];
}

/** CIE Lab (D50) to linear sRGB, through XYZ and the Bradford D50 to D65 adaptation. */
function labToLinear(l: number, a: number, b: number): [number, number, number] {
  const fy = (l + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const e = 216 / 24389;
  const k = 24389 / 27;
  const inv = (f: number) => (f ** 3 > e ? f ** 3 : (116 * f - 16) / k);
  const [x, y, z] = [inv(fx) * 0.96422, (l > k * e ? fy ** 3 : l / k) * 1, inv(fz) * 0.82521];
  const [x65, y65, z65] = [
    0.9554734527042182 * x - 0.023098536874261423 * y + 0.0632593086610217 * z,
    -0.028369706963208136 * x + 1.0099954580058226 * y + 0.021041398966943008 * z,
    0.012314001688319899 * x - 0.020507696433477912 * y + 1.3303659366080753 * z,
  ];
  return [
    3.2409699419045226 * x65 - 1.537383177570094 * y65 - 0.4986107602930034 * z65,
    -0.9692436362808796 * x65 + 1.8759675015077202 * y65 + 0.04155505740717559 * z65,
    0.05563007969699366 * x65 - 0.20397695888897652 * y65 + 1.0569715142428786 * z65,
  ];
}

/** HSL (h degrees, s and l 0..1) to sRGB 0..1. */
function hslToSrgb(hue: number, s: number, l: number): [number, number, number] {
  const h = ((hue % 360) + 360) % 360;
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}

/**
 * `value` as sRGB channels (0..1, gamma-encoded as the browser blends them) and alpha, or undefined
 * for a value this check does not read (a `var()`, a keyword, a malformed color). Covers the forms
 * `app.update` takes and the presets use; a color outside sRGB is clamped into it.
 */
export function srgbaOf(value: string): Rgba | undefined {
  const text = value.trim();
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/iu.exec(text);
  if (hex !== null) {
    const digits = hex[1]!.length <= 4 ? hex[1]!.replace(/./gu, "$&$&") : hex[1]!;
    const channels = digits.match(/../gu)!.map((pair) => Number.parseInt(pair, 16) / 255);
    return [channels[0]!, channels[1]!, channels[2]!, channels[3] ?? 1];
  }
  const fn = /^(rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(([^()]*)\)$/iu.exec(text);
  if (fn === null) return undefined;
  const name = fn[1]!.toLowerCase().replace(/a$/u, "");
  const [channelText, alphaText, ...rest] = fn[2]!.includes(",")
    ? (() => {
        const parts = fn[2]!.split(",").map((part) => part.trim());
        return parts.length < 3 || parts.length > 4
          ? [undefined]
          : [parts.slice(0, 3).join(" "), parts[3]];
      })()
    : fn[2]!.split("/").map((part) => part.trim());
  if (rest.length > 0 || channelText === undefined) return undefined;
  const parts = channelText.split(/\s+/u);
  if (parts.length !== 3) return undefined;
  const alpha = alphaText === undefined ? 1 : component(alphaText, 1);
  const scales: Record<string, readonly number[]> = {
    rgb: [255, 255, 255],
    hsl: [1, 1, 1],
    hwb: [1, 1, 1],
    lab: [100, 125, 125],
    lch: [100, 150, 1],
    oklab: [1, 0.4, 0.4],
    oklch: [1, 0.4, 1],
  };
  const values = parts.map((part, index) => component(part, scales[name]![index]!));
  if (alpha === undefined || values.some((v) => v === undefined)) return undefined;
  const [c0, c1, c2] = values as [number, number, number];
  let srgb: [number, number, number];
  if (name === "rgb") srgb = [c0 / 255, c1 / 255, c2 / 255];
  else if (name === "hsl" || name === "hwb") {
    // A bare number in hsl() and hwb() is a percentage of 100.
    const fraction = (part: string, v: number) => (part.endsWith("%") ? v : v / 100);
    const s = fraction(parts[1]!, c1);
    const l = fraction(parts[2]!, c2);
    if (name === "hsl") srgb = hslToSrgb(c0, s, l);
    else {
      const [w, b] = s + l >= 1 ? [s / (s + l), l / (s + l)] : [s, l];
      srgb = hslToSrgb(c0, 1, 0.5).map((v) => v * (1 - w - b) + w) as [number, number, number];
    }
  } else {
    const polar = name === "lch" || name === "oklch";
    const [a, b] = polar
      ? [c1 * Math.cos((c2 * Math.PI) / 180), c1 * Math.sin((c2 * Math.PI) / 180)]
      : [c1, c2];
    const linear = name.startsWith("ok") ? oklabToLinear(c0, a, b) : labToLinear(c0, a, b);
    srgb = linear.map((v) => fromLinear(Math.min(1, Math.max(0, v)))) as [number, number, number];
  }
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  return [clamp(srgb[0]), clamp(srgb[1]), clamp(srgb[2]), clamp(alpha)];
}

/** `top` drawn over the opaque `under`, in encoded sRGB as the browser composites. */
const over = (top: Rgba, under: Rgba): Rgba => [
  top[0] * top[3] + under[0] * (1 - top[3]),
  top[1] * top[3] + under[1] * (1 - top[3]),
  top[2] * top[3] + under[2] * (1 - top[3]),
  1,
];

const luminance = (c: Rgba) =>
  0.2126 * toLinear(c[0]) + 0.7152 * toLinear(c[1]) + 0.0722 * toLinear(c[2]);

/** The WCAG 2 contrast ratio of two opaque colors. */
export function contrastRatioV1(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * The pairs under the minimum in the theme of `preset` (null: the catalog theme) with `colors` and
 * `darkColors` over it. A pair is checked when one of its colors is the app's own (in `colors` or
 * `darkColors`) and the entry touched it: `touched` holds per mode the tokens whose value the
 * entry changed, or `"all"` when it changed the preset. A preset's own pairs are its author's, so
 * they are never reported. A translucent color is drawn over the mode's background; a pair with a
 * value the check cannot read, or over a translucent background, is skipped.
 */
export function appThemeLowContrastV1(input: {
  readonly preset: string | null;
  readonly colors: Readonly<Record<string, string>>;
  readonly darkColors: Readonly<Record<string, string>>;
  readonly touched: Readonly<Record<"light" | "dark", ReadonlySet<string> | "all">>;
}): readonly AppLowContrastV1[] {
  const palette = CATALOG_THEME_PALETTES.get(input.preset ?? "default");
  if (palette === undefined) return [];
  const out: AppLowContrastV1[] = [];
  for (const mode of ["light", "dark"] as const) {
    const touched = input.touched[mode];
    if (touched !== "all" && touched.size === 0) continue;
    const overrides = mode === "light" ? input.colors : input.darkColors;
    const value = (token: string) => overrides[token] ?? palette[mode][token];
    const page = srgbaOf(value("background") ?? "");
    if (page === undefined || page[3] < 1) continue;
    for (const [background, foreground] of APP_CONTRAST_PAIRS_V1) {
      if (!Object.hasOwn(overrides, background) && !Object.hasOwn(overrides, foreground)) continue;
      if (touched !== "all" && !touched.has(background) && !touched.has(foreground)) continue;
      const bg = srgbaOf(value(background) ?? "");
      const fg = srgbaOf(value(foreground) ?? "");
      if (bg === undefined || fg === undefined) continue;
      const shownBg = bg[3] < 1 ? over(bg, page) : bg;
      const ratio = contrastRatioV1(shownBg, fg[3] < 1 ? over(fg, shownBg) : fg);
      if (ratio < APP_CONTRAST_MINIMUM_V1) {
        // Moving a surface nearer the page clears page text only when that text reads on the page.
        const surfaceMoves =
          background !== "background" &&
          foreground !== `${background}-foreground` &&
          Object.hasOwn(overrides, background) &&
          contrastRatioV1(page, fg[3] < 1 ? over(fg, page) : fg) >= APP_CONTRAST_MINIMUM_V1;
        out.push(
          Object.freeze({
            mode,
            background,
            foreground,
            ratio: Math.floor(ratio * 100) / 100,
            move: surfaceMoves ? "background" : "foreground",
          }),
        );
      }
    }
  }
  return Object.freeze(out);
}
