/**
 * A catalog theme's look as one line of text, for a product agent that cannot see a swatch
 * (`gen-catalog-themes.mts` writes it into `themes.gen.ts` as `look`; the guidance lists it).
 *
 *   `starry-night`: white page, blue primary (#3a5ba0), light golden secondary, sky-blue accent;
 *   serif text (Libre Baskerville); medium corners. Dark: near-black page, blue primary.
 *
 * Every word comes from a fixed vocabulary over a color's OKLCH lightness L, chroma C and hue h
 * (`colorName`), so the same theme always reads the same.
 */

type Styles = Readonly<Record<string, string>>;

/** OKLCH of a `#rrggbb` or `oklch(L C h)` value (L 0..1, h in degrees, h 0 without chroma). */
export function oklchOf(value: string): {
  readonly l: number;
  readonly c: number;
  readonly h: number;
} {
  const oklch = /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/u.exec(value.trim());
  if (oklch !== null) return { l: Number(oklch[1]), c: Number(oklch[2]), h: Number(oklch[3]) };
  const hex = /^#([0-9a-f]{6})$/iu.exec(value.trim());
  if (hex === null) throw new Error(`catalog-theme-look: unsupported color ${value}`);
  const n = Number.parseInt(hex[1]!, 16);
  // sRGB to linear light, then Björn Ottosson's OKLab matrices.
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((channel) => {
    const v = channel / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const lms = [
    0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b,
    0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b,
    0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b,
  ].map(Math.cbrt) as [number, number, number];
  const L = 0.2104542553 * lms[0] + 0.793617785 * lms[1] - 0.0040720468 * lms[2];
  const A = 1.9779984951 * lms[0] - 2.428592205 * lms[1] + 0.4505937099 * lms[2];
  const B = 0.0259040371 * lms[0] + 0.7827717662 * lms[1] - 0.808675766 * lms[2];
  const c = Math.hypot(A, B);
  const h = c < 1e-4 ? 0 : (Math.atan2(B, A) * 180) / Math.PI;
  return { l: L, c, h: h < 0 ? h + 360 : h };
}

/** `value` as `#rrggbb`: a hex as written (lower case), an OKLCH color converted and clamped to sRGB. */
export function hexOf(value: string): string {
  if (/^#[0-9a-f]{6}$/iu.test(value.trim())) return value.trim().toLowerCase();
  const { l, c, h } = oklchOf(value);
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const lms = [
    l + 0.3963377774 * a + 0.2158037573 * b,
    l - 0.1055613458 * a - 0.0638541728 * b,
    l - 0.0894841775 * a - 1.291485548 * b,
  ].map((v) => v ** 3) as [number, number, number];
  const linear = [
    4.0767416621 * lms[0] - 3.3077115913 * lms[1] + 0.2309699292 * lms[2],
    -1.2684380046 * lms[0] + 2.6097574011 * lms[1] - 0.3413193965 * lms[2],
    -0.0041960863 * lms[0] - 0.7034186147 * lms[1] + 1.707614701 * lms[2],
  ];
  return `#${linear
    .map((v) => {
      const clamped = Math.min(1, Math.max(0, v));
      const srgb = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
      return Math.round(srgb * 255)
        .toString(16)
        .padStart(2, "0");
    })
    .join("")}`;
}

/** The hue word of a chromatic color, by hue band; the warm bands split by lightness and chroma. */
function hueWord(l: number, c: number, h: number): string {
  if (h < 20 || h >= 340) return "pink";
  if (h < 110 && l >= 0.8 && c < 0.08 && h >= 45) return "beige";
  // Tan (light and muted) is brown too; a light peach keeps orange.
  if (h < 100 && l < 0.8 && c < (l < 0.7 ? 0.1 : 0.07)) return "brown";
  if (h < 33) return "red";
  if (h < 70) return "orange";
  if (h < 100) return l < 0.85 ? "amber" : "golden";
  if (h < 125) return l < 0.8 ? "olive" : "yellow";
  if (h < 170) return "green";
  if (h < 215) return "teal";
  if (h < 250) return l >= 0.6 ? "sky-blue" : "blue";
  if (h < 275) return l < 0.45 ? "navy" : "blue";
  if (h < 300) return "violet";
  return "purple";
}

/** The tint word of a low-chroma color: warm, blue, green or pink. */
function tintWord(h: number): string {
  if (h >= 20 && h < 125) return "warm";
  if (h >= 125 && h < 180) return "green";
  if (h >= 180 && h < 300) return "blue";
  return "pink";
}

/**
 * A color's name. Neutral (C below 0.015, or 0.012 when L is under 0.35): white, off-white, light
 * gray, gray, dark gray, near-black by L. Tinted (C below 0.05, or below 0.025 when L is under
 * 0.3): cream or off-white when very light, near-black when very dark, else
 * `<pale|light|dark> <warm|blue|green|pink>-gray`. Otherwise a hue word (`hueWord`) after bright
 * (C 0.14 and up with L 0.75 and up), else pale (L 0.9 and up), light (0.75), none (0.45), dark
 * (0.3) or deep.
 */
export function colorName(value: string): string {
  const { l, c, h } = oklchOf(value);
  if (c < (l < 0.35 ? 0.012 : 0.015)) {
    if (l >= 0.97) return "white";
    if (l >= 0.92) return "off-white";
    if (l >= 0.75) return "light gray";
    if (l >= 0.45) return "gray";
    if (l >= 0.25) return "dark gray";
    return "near-black";
  }
  if (c < (l < 0.3 ? 0.025 : 0.05)) {
    if (l >= 0.95) return tintWord(h) === "warm" ? "cream" : "off-white";
    if (l < 0.25) return "near-black";
    const tint = tintWord(h);
    if (tint === "warm" && c >= 0.03 && l < 0.65) return "brown";
    const shade = l >= 0.85 ? "pale " : l >= 0.65 ? "light " : l < 0.4 ? "dark " : "";
    return `${shade}${tint === "warm" ? "warm" : tint}-gray`;
  }
  const shade =
    c >= 0.14 && l >= 0.75
      ? "bright "
      : l >= 0.9
        ? "pale "
        : l >= 0.75
          ? "light "
          : l >= 0.45
            ? ""
            : l >= 0.3
              ? "dark "
              : "deep ";
  return `${shade}${hueWord(l, c, h)}`;
}

const SYSTEM_FAMILIES = new Set(["ui-sans-serif", "system-ui", "ui-serif", "ui-monospace"]);

/** A font stack as `<sans|serif|mono> text (<first family>)`; the device's font names none. */
export function fontPhrase(stack: string): string {
  const families = stack.split(",").map((part) => part.trim().replace(/^['"]|['"]$/gu, ""));
  const generic = families.find((family) =>
    ["sans-serif", "serif", "monospace", "ui-sans-serif", "ui-serif", "ui-monospace"].includes(
      family,
    ),
  );
  const kind =
    generic === "serif" || generic === "ui-serif"
      ? "serif"
      : generic === "monospace" || generic === "ui-monospace"
        ? "mono"
        : "sans";
  const first = families[0]!;
  const named = SYSTEM_FAMILIES.has(first) || first === generic ? "system font" : first;
  return `${kind} text (${named})`;
}

/** Corners from the radius: sharp up to 0.25rem, rounded from 0.75rem, medium between. */
export function cornerWord(radius: string): string {
  const match = /^([\d.]+)(rem|px)?$/u.exec(radius.trim());
  if (match === null) throw new Error(`catalog-theme-look: unsupported radius ${radius}`);
  const rem = Number(match[1]) / (match[2] === "px" ? 16 : 1);
  return rem <= 0.25 ? "sharp corners" : rem >= 0.75 ? "rounded corners" : "medium corners";
}

/** The neutral names: grays, whites, cream and near-black, tinted or not. */
const NEUTRAL = /(?:^|-|\s)(?:white|off-white|gray|cream|near-black)$/u;

/**
 * One theme's look: the light page, primary (with its hex) and the secondary and accent that are not
 * neutral; the body font; the corners; then the dark page and primary.
 */
export function catalogThemeLook(
  theme: Readonly<{ id: string; label: string; light: Styles; dark: Styles }>,
): string {
  const { light, dark } = theme;
  // A neutral secondary or accent tells little; only colored ones are named.
  const colored = (["secondary", "accent"] as const).filter(
    (key) => !NEUTRAL.test(colorName(light[key]!)),
  );
  const names = colored.map((key) => colorName(light[key]!));
  const supporting =
    names.length === 2 && names[0] === names[1]
      ? `, ${names[0]} secondary and accent`
      : colored.map((key, index) => `, ${names[index]} ${key}`).join("");
  return (
    `\`${theme.id}\`: ${colorName(light.background!)} page, ` +
    `${colorName(light.primary!)} primary (${hexOf(light.primary!)})${supporting}; ` +
    `${fontPhrase(light["font-sans"]!)}; ${cornerWord(light.radius!)}. ` +
    `Dark: ${colorName(dark.background!)} page, ${colorName(dark.primary!)} primary.`
  );
}
