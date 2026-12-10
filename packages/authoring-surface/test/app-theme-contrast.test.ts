// app.update's contrast check: color parsing, WCAG ratios, and which pairs of the resulting theme
// it reports.
import { describe, expect, test } from "vitest";

import { CATALOG_THEME_PALETTES } from "@karst/catalog/theme-palettes";

import {
  APP_CONTRAST_PAIRS_V1,
  appThemeLowContrastV1,
  contrastRatioV1,
  srgbaOf,
} from "../src/app-theme-contrast";
import { lowContrastNoteV1 } from "../src/source-target-tools";

const ratio = (a: string, b: string) => contrastRatioV1(srgbaOf(a)!, srgbaOf(b)!);

describe("colors and ratios", () => {
  test("WCAG ratios of known pairs", () => {
    expect(ratio("#ffffff", "#000000")).toBeCloseTo(21, 5);
    expect(ratio("#fff", "#777777")).toBeCloseTo(4.48, 2);
    expect(ratio("#ffffff", "#767676")).toBeGreaterThanOrEqual(4.5);
  });

  test("each color form app.update takes reads as the same sRGB color", () => {
    const white = srgbaOf("#ffffff")!;
    for (const form of [
      "#fff",
      "#ffff",
      "#ffffffff",
      "rgb(255 255 255)",
      "rgb(100% 100% 100%)",
      "rgba(255, 255, 255, 1)",
      "hsl(0 0% 100%)",
      "hsl(0, 0%, 100%)",
      "hwb(0 100% 0%)",
      "oklch(1 0 0)",
      "oklab(1 0 0)",
      "lab(100 0 0)",
      "lch(100 0 0)",
    ])
      expect(
        srgbaOf(form)!.map((v) => Number(v.toFixed(3))),
        form,
      ).toEqual(white.map((v) => Number(v.toFixed(3))));
    expect(srgbaOf("oklch(0.5 0.1 200 / 0.25)")![3]).toBe(0.25);
    // A chromatic color per form against its sRGB value: lab as lightningcss converts it, oklch
    // as the inverse of catalog-theme-look.mts's conversion.
    const rgb = (value: string) =>
      srgbaOf(value)!
        .slice(0, 3)
        .map((v) => Math.round(v * 255));
    for (const [form, expected] of [
      ["#336699", [51, 102, 153]],
      ["#369", [51, 102, 153]],
      ["rgb(51 102 153)", [51, 102, 153]],
      ["rgb(20% 40% 60%)", [51, 102, 153]],
      ["hsl(210 50% 40%)", [51, 102, 153]],
      ["hsl(-150 50% 40%)", [51, 102, 153]],
      ["hwb(210 20% 40%)", [51, 102, 153]],
      ["lab(50 20 -30)", [133, 108, 170]],
      ["oklch(0.5 0.1 250)", [50, 102, 154]],
    ] as const)
      for (const [index, channel] of rgb(form).entries())
        expect(
          Math.abs(channel - expected[index]!),
          `${form} channel ${index}`,
        ).toBeLessThanOrEqual(1);
    expect(srgbaOf("rgba(1, 2, 3, 0.5, 9)")).toBeUndefined();
    expect(srgbaOf("var(--brand)")).toBeUndefined();
    expect(srgbaOf("red")).toBeUndefined();
  });
});

describe("the theme check", () => {
  const none = new Set<string>();
  test("the catalog theme and its untouched pairs report nothing", () => {
    expect(
      appThemeLowContrastV1({
        preset: null,
        colors: {},
        darkColors: {},
        touched: { light: "all", dark: "all" },
      }),
    ).toEqual([]);
  });

  test("an override under 4.5:1 reports its pair and mode, rounded down; other modes and pairs do not", () => {
    const low = appThemeLowContrastV1({
      preset: null,
      colors: { primary: "#ffeb3b" },
      darkColors: {},
      touched: { light: new Set(["primary"]), dark: none },
    });
    expect(low).toEqual([
      {
        mode: "light",
        background: "primary",
        foreground: "primary-foreground",
        ratio: expect.any(Number),
        move: "foreground",
      },
    ]);
    expect(low[0]!.ratio).toBeLessThan(4.5);
    expect(Math.round(low[0]!.ratio * 100)).toBe(low[0]!.ratio * 100);
    // The same color with its foreground changed too passes.
    expect(
      appThemeLowContrastV1({
        preset: null,
        colors: { primary: "#ffeb3b", "primary-foreground": "#1a1a1a" },
        darkColors: {},
        touched: { light: new Set(["primary", "primary-foreground"]), dark: none },
      }),
    ).toEqual([]);
  });

  test("a preset change checks every pair holding an override kept, and never a preset's own pair", () => {
    const all = { light: "all", dark: "all" } as const;
    expect(
      appThemeLowContrastV1({
        preset: "violet-bloom",
        colors: { foreground: "#eeeeee" },
        darkColors: {},
        touched: all,
      }),
    ).toEqual(
      [
        ["background", "foreground"],
        ["card", "foreground"],
        ["popover", "foreground"],
      ].map(([background, foreground]) =>
        expect.objectContaining({ mode: "light", background, foreground }),
      ),
    );
    // modern-minimal's own primary pair is under 4.5:1; with no override it is not reported.
    const own = appThemeLowContrastV1({
      preset: "modern-minimal",
      colors: {},
      darkColors: {},
      touched: all,
    });
    expect(own).toEqual([]);
    expect(
      appThemeLowContrastV1({
        preset: "modern-minimal",
        colors: { "primary-foreground": "#ffffff" },
        darkColors: {},
        touched: all,
      }),
    ).toEqual([expect.objectContaining({ mode: "light", background: "primary" })]);
  });

  test("a removed override leaves its pair to the preset, so it is not reported", () => {
    expect(
      appThemeLowContrastV1({
        preset: "modern-minimal",
        colors: {},
        darkColors: {},
        touched: { light: new Set(["primary"]), dark: new Set() },
      }),
    ).toEqual([]);
  });

  test("a translucent color is drawn over its background in encoded sRGB, as the browser draws it", () => {
    // Black at 0.6 on white shows as #666666, 5.74:1: it passes.
    expect(
      appThemeLowContrastV1({
        preset: "modern-minimal",
        colors: { foreground: "rgb(0 0 0 / 0.6)" },
        darkColors: {},
        touched: { light: new Set(["foreground"]), dark: none },
      }),
    ).toEqual([]);
    // White at 0.4 on the catalog theme's dark page, card and popover is under 4.5:1.
    expect(
      appThemeLowContrastV1({
        preset: null,
        colors: {},
        darkColors: { foreground: "rgb(255 255 255 / 0.4)" },
        touched: { light: none, dark: new Set(["foreground"]) },
      }).map((row) => `${row.mode} ${row.background}`),
    ).toEqual(["dark background", "dark card", "dark popover"]);
  });

  // The Pondr run's dark theme (GAPS #6611): page text on a teal page, a cream card. Catalog parts
  // draw `foreground` and `muted-foreground` on `card` and `popover` (the outline Button, a card
  // description, Helm's turn cards), so those pairs are checked beside `card-foreground`.
  const pondr = {
    background: "#1d3b38",
    foreground: "#f4ecd8",
    card: "#fbf5e6",
    "card-foreground": "#1f2624",
    "muted-foreground": "#b3c7bc",
  };
  const darkTouched = (colors: Record<string, string>) => ({
    light: none,
    dark: new Set(Object.keys(colors)),
  });

  test("page text on a light card in a dark theme is reported per pair, and its note names the pair", () => {
    const low = appThemeLowContrastV1({
      preset: null,
      colors: {},
      darkColors: pondr,
      touched: darkTouched(pondr),
    });
    expect(low).toEqual([
      // Surface and text are both the app's: the text must read on the page too, so the card moves.
      {
        mode: "dark",
        background: "card",
        foreground: "foreground",
        ratio: 1.08,
        move: "background",
      },
      {
        mode: "dark",
        background: "card",
        foreground: "muted-foreground",
        ratio: 1.63,
        move: "background",
      },
    ]);
    const note = lowContrastNoteV1(low[1]!);
    expect(note).toMatchObject({
      code: "KST_APP_THEME_LOW_CONTRAST",
      repair: {
        id: "raise-theme-contrast",
        params: {
          mode: "dark",
          background: "card",
          foreground: "muted-foreground",
          move: "background",
        },
      },
    });
    expect(note.message).toContain("muted-foreground text on card");
    expect(note.message).toContain("theme.darkColors setting card");
  });

  test("a dark card under cream page text passes; a light popover under it is reported", () => {
    const darkCard = { ...pondr, card: "#24433f", "card-foreground": "#f4ecd8" };
    expect(
      appThemeLowContrastV1({
        preset: null,
        colors: {},
        darkColors: darkCard,
        touched: darkTouched(darkCard),
      }),
    ).toEqual([]);
    const lightPopover = { ...darkCard, popover: "#fbf5e6", "popover-foreground": "#1f2624" };
    expect(
      appThemeLowContrastV1({
        preset: null,
        colors: {},
        darkColors: lightPopover,
        touched: darkTouched(lightPopover),
      }).map((row) => `${row.foreground} on ${row.background}`),
    ).toEqual(["foreground on popover", "muted-foreground on popover"]);
  });

  test("muted-foreground on the page and popover-foreground on popover are checked in each mode", () => {
    // shadcn's zinc muted text on white is 4.83:1: on the page it passes. On the catalog theme's
    // muted fill it is 4.17:1, which the Tabs list draws, so that pair is reported.
    expect(ratio("#ffffff", "#71717a")).toBeGreaterThanOrEqual(4.5);
    expect(
      appThemeLowContrastV1({
        preset: null,
        colors: { background: "#ffffff", "muted-foreground": "#71717a" },
        darkColors: {},
        touched: { light: new Set(["background", "muted-foreground"]), dark: none },
      }).map((row) => `${row.foreground} on ${row.background} ${row.ratio}`),
    ).toEqual(["muted-foreground on muted 4.17"]);
    expect(
      appThemeLowContrastV1({
        preset: null,
        colors: { "muted-foreground": "#a1a1aa" },
        darkColors: { popover: "#e4e4e7" },
        touched: { light: new Set(["muted-foreground"]), dark: new Set(["popover"]) },
      }).map((row) => `${row.mode} ${row.foreground} on ${row.background}`),
    ).toEqual([
      "light muted-foreground on background",
      "light muted-foreground on card",
      "light muted-foreground on popover",
      "light muted-foreground on muted",
      "dark popover-foreground on popover",
      "dark foreground on popover",
      "dark muted-foreground on popover",
    ]);
  });

  test("a surface the app set moves only when the text reads on the page; else the text moves", () => {
    // bubblegum's page under tweakcn's muted text (#7a7a7a) is 3.57:1, so no card clears it
    // (#ffffff gives 4.29:1): the text must move.
    const low = appThemeLowContrastV1({
      preset: "bubblegum",
      colors: { card: "#fdedc9", "card-foreground": "#1f2624", "muted-foreground": "#7a7a7a" },
      darkColors: {},
      touched: { light: new Set(["card", "card-foreground"]), dark: none },
    });
    expect(low).toContainEqual({
      mode: "light",
      background: "card",
      foreground: "muted-foreground",
      ratio: 3.7,
      move: "foreground",
    });
    expect(
      lowContrastNoteV1(low.find((row) => row.foreground === "muted-foreground")!).message,
    ).toContain("theme.colors setting muted-foreground further from card");
  });

  test("page text on card or popover moves the color the app set: the surface, else the text", () => {
    // Only the text is the app's: the preset's card is already near its page, so moving the card
    // could never clear the pair; the text moves away from the card.
    const textOnly = appThemeLowContrastV1({
      preset: null,
      colors: { "muted-foreground": "#a1a1aa" },
      darkColors: {},
      touched: { light: new Set(["muted-foreground"]), dark: none },
    });
    expect(textOnly.map((row) => `${row.background} ${row.move}`)).toEqual([
      "background foreground",
      "card foreground",
      "popover foreground",
      "muted foreground",
    ]);
    const note = lowContrastNoteV1(textOnly[1]!);
    expect(note.message).toContain("muted-foreground text on card");
    expect(note.message).toContain("theme.colors setting muted-foreground further from card");
    expect(note.message).not.toContain("setting card");
    // Only the surface is the app's: the surface moves nearer the page.
    const surfaceOnly = appThemeLowContrastV1({
      preset: null,
      colors: {},
      darkColors: { card: "#fbf5e6", "card-foreground": "#1f2624" },
      touched: { light: none, dark: new Set(["card", "card-foreground"]) },
    });
    expect(surfaceOnly.map((row) => `${row.foreground} ${row.move}`)).toEqual([
      "foreground background",
      "muted-foreground background",
    ]);
    expect(lowContrastNoteV1(surfaceOnly[0]!).message).toContain(
      "theme.darkColors setting card near background",
    );
  });

  test("muted-foreground on muted is checked in each mode", () => {
    expect(
      appThemeLowContrastV1({
        preset: null,
        colors: { muted: "#a1a1aa" },
        darkColors: { muted: "#d4d4d8" },
        touched: { light: new Set(["muted"]), dark: new Set(["muted"]) },
      }).map((row) => `${row.mode} ${row.foreground} on ${row.background} ${row.move}`),
    ).toEqual([
      "light muted-foreground on muted foreground",
      "dark muted-foreground on muted foreground",
    ]);
    // A muted fill near the page under the catalog's muted text passes.
    expect(
      appThemeLowContrastV1({
        preset: null,
        colors: { muted: "#f4f4f5" },
        darkColors: { muted: "#27272a" },
        touched: { light: new Set(["muted"]), dark: new Set(["muted"]) },
      }),
    ).toEqual([]);
  });

  test("every catalog theme reads page text on its page, card, popover and muted in both modes", () => {
    // Each palette's colors as the app's own, so every pair is checked as a write would be.
    const pageText = new Set(
      APP_CONTRAST_PAIRS_V1.filter(
        ([, text]) => text === "foreground" || text === "muted-foreground",
      ).map(([surface, text]) => `${text} on ${surface}`),
    );
    expect(pageText.size).toBe(7);
    expect(CATALOG_THEME_PALETTES.size).toBeGreaterThan(40);
    const failing = [...CATALOG_THEME_PALETTES].flatMap(([id, palette]) =>
      appThemeLowContrastV1({
        preset: id,
        colors: palette.light,
        darkColors: palette.dark,
        touched: { light: "all", dark: "all" },
      })
        .filter((row) => pageText.has(`${row.foreground} on ${row.background}`))
        .map((row) => `${id} ${row.mode} ${row.foreground} on ${row.background} ${row.ratio}`),
    );
    expect(failing).toEqual([]);
  });

  test("a value the check cannot read skips its pair", () => {
    expect(
      appThemeLowContrastV1({
        preset: null,
        colors: { primary: "var(--brand)" },
        darkColors: {},
        touched: { light: new Set(["primary"]), dark: none },
      }),
    ).toEqual([]);
  });
});
