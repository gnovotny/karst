import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

import { codeThemes } from "../src/solid/lib/shiki-highlighter";

const THEME = readFileSync(new URL("../src/theme.css", import.meta.url), "utf8");
const STATUSES = ["info", "success", "warning", "error"] as const;
const AA_TEXT = 4.5;
const AA_NON_TEXT = 3;
const MODES = [":root", `[data-kb-theme="dark"]`];

type Oklch = readonly [lightness: number, chroma: number, hue: number];

function block(selector: string): string {
  const start = THEME.indexOf(`${selector} {`);
  expect(start, `${selector} block`).toBeGreaterThanOrEqual(0);
  return THEME.slice(start, THEME.indexOf("}", start));
}

function token(css: string, name: string): Oklch {
  const match = new RegExp(`--${name}: oklch\\(([\\d.]+) ([\\d.]+) ([\\d.]+)\\)`, "u").exec(css);
  if (match === null) throw new Error(`theme has no oklch --${name}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** An OKLCH color as linear sRGB, clipped to the gamut. */
function linearRgb([lightness, chroma, hue]: Oklch): [number, number, number] {
  const a = chroma * Math.cos((hue * Math.PI) / 180);
  const b = chroma * Math.sin((hue * Math.PI) / 180);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clip = (value: number): number => Math.min(1, Math.max(0, value));
  return [
    clip(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    clip(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    clip(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

const relative = ([r, g, b]: readonly number[]): number => 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;

/** WCAG relative luminance of an sRGB-clipped OKLCH color. */
function luminance(color: Oklch): number {
  return relative(linearRgb(color));
}

const encode = (value: number): number =>
  value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055;
const decode = (value: number): number =>
  value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;

/** The luminance of `color` at `alpha` painted over `under`, blended as the browser does (sRGB). */
function over(color: Oklch, alpha: number, under: Oklch): number {
  const top = linearRgb(color);
  const bottom = linearRgb(under);
  return relative(
    top.map((channel, at) => decode(alpha * encode(channel) + (1 - alpha) * encode(bottom[at]!))),
  );
}

/** WCAG relative luminance of an opaque `#rrggbb` color. */
function hexLuminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const value = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(first: number, second: number): number {
  const [high, low] = [first, second].sort((x, y) => y - x) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

function contrast(first: Oklch, second: Oklch): number {
  return ratio(luminance(first), luminance(second));
}

describe("focus ring", () => {
  test("an element without its own focus style gets a 1px ring outline with no offset", () => {
    const rule = block(`:focus-visible:not([tabindex="-1"])`);
    expect(rule).toContain("outline: 1px solid var(--ring);");
    expect(rule).not.toContain("outline-offset");
  });

  test.each(MODES)("%s ring is visible on the page and the sidebar", (selector) => {
    const css = block(selector);
    expect(contrast(token(css, "ring"), token(css, "background"))).toBeGreaterThanOrEqual(
      AA_NON_TEXT,
    );
    expect(contrast(token(css, "sidebar-ring"), token(css, "sidebar"))).toBeGreaterThanOrEqual(
      AA_NON_TEXT,
    );
  });
});

describe("status tokens", () => {
  test.each(STATUSES)("%s text is readable on its own background in both modes", (status) => {
    for (const selector of MODES) {
      const css = block(selector);
      const ratio = contrast(token(css, `${status}-foreground`), token(css, status));
      expect(ratio, `${selector} ${status}`).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });
});

const CODE_BLOCK = readFileSync(new URL("../src/solid/ui/code-block.tsx", import.meta.url), "utf8");

/** Every token color of `kind`'s code theme. */
function tokenColors(kind: "light" | "dark"): string[] {
  const theme = codeThemes[kind];
  const colors = new Set([
    theme.colors?.["editor.foreground"],
    ...(theme.tokenColors ?? []).map((entry) => entry.settings.foreground),
  ]);
  colors.delete(undefined);
  return [...colors] as string[];
}

describe("code token colors", () => {
  // CodeBlock and Markdown draw highlighted code on `--background`; theme.css paints each token's
  // `--shiki-light` or `--shiki-dark` color and no token background.
  test.each([
    ["light", MODES[0]!],
    ["dark", MODES[1]!],
  ] as const)("every %s token color is readable on the code background", (kind, selector) => {
    const background = luminance(token(block(selector), "background"));
    const theme = codeThemes[kind];
    const colors = new Set([
      theme.colors?.["editor.foreground"],
      ...(theme.tokenColors ?? []).map((entry) => entry.settings.foreground),
    ]);
    colors.delete(undefined);
    expect(colors.size).toBeGreaterThan(5);
    const failing = [...colors]
      .map((color) => [color!, ratio(hexLuminance(color!), background)] as const)
      .filter(([color, found]) => !/^#[0-9a-f]{6}$/iu.test(color) || found < AA_TEXT);
    expect(failing).toEqual([]);
  });

  // CodeBlock tints a patch's removed and added lines (`bg-error/40`, `bg-success` over
  // `--background`); its tokens, comments included, stay readable on both.
  test.each([
    ["light", MODES[0]!],
    ["dark", MODES[1]!],
  ] as const)("every %s token color is readable on CodeBlock's diff tints", (kind, selector) => {
    const css = block(selector);
    const tints = [...CODE_BLOCK.matchAll(/\bbg-(error|success)(?:\/(\d+))?\b/gu)].map(
      ([, name, percent]) => ({
        tint: `${name!}${percent === undefined ? "" : `/${percent}`}`,
        luminance: over(
          token(css, name!),
          percent === undefined ? 1 : Number(percent) / 100,
          token(css, "background"),
        ),
      }),
    );
    expect(tints.map(({ tint }) => tint).sort()).toEqual(["error/40", "success"]);
    const failing = tints.flatMap(({ tint, luminance: under }) =>
      tokenColors(kind)
        .map((color) => [tint, color, ratio(hexLuminance(color), under)] as const)
        .filter(([, , found]) => found < AA_TEXT),
    );
    expect(failing).toEqual([]);
  });
});
