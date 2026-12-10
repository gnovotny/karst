// @vitest-environment jsdom
import { afterEach, describe, expect, test } from "vitest";

import { CATALOG_THEME_COLORS } from "../src/theme-colors";
import { TAG_HUES, tagHueAt } from "../src/tag-palette";
import { Badge, badgeVariants } from "../src/solid/ui/badge";
import { mount } from "./solid-harness";

const mounted: Array<{ dispose: () => void }> = [];
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
});

describe("tag palette", () => {
  test("hands out hues in palette order and starts again past the last one", () => {
    expect(TAG_HUES.map((_, position) => tagHueAt(position))).toEqual([...TAG_HUES]);
    expect(tagHueAt(TAG_HUES.length)).toBe(TAG_HUES[0]);
    expect(tagHueAt(TAG_HUES.length + 2)).toBe(TAG_HUES[2]);
    expect(tagHueAt(TAG_HUES.length * 3 + 4)).toBe(TAG_HUES[4]);
  });

  test("refuses a position that is not a non-negative integer", () => {
    for (const position of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])
      expect(() => tagHueAt(position), String(position)).toThrow(RangeError);
  });

  test("every hue has a theme color row", () => {
    for (const hue of TAG_HUES)
      expect(CATALOG_THEME_COLORS[`tag-${hue}`], hue).toMatchObject({
        background: `tag-${hue}`,
        text: `tag-${hue}-foreground`,
      });
  });
});

describe("Badge color", () => {
  const classes = (props: { variant?: "error"; color?: (typeof TAG_HUES)[number] }): string[] => {
    const m = mount(() => <Badge {...props}>Todo</Badge>);
    mounted.push(m);
    return [...m.host.firstElementChild!.classList];
  };

  test("has one color class set per palette hue", () => {
    // The cva keys are literal so Tailwind sees the class names; they must stay the palette.
    const written = TAG_HUES.map((hue) => badgeVariants({ color: hue }));
    for (const [index, hue] of TAG_HUES.entries())
      expect(written[index], hue).toContain(`bg-tag-${hue} text-tag-${hue}-foreground`);
  });

  test("a hue replaces the variant's colors, and no hue keeps them", () => {
    expect(classes({ variant: "error" })).toEqual(
      expect.arrayContaining(["bg-error", "text-error-foreground"]),
    );
    const tagged = classes({ variant: "error", color: "teal" });
    expect(tagged).toEqual(
      expect.arrayContaining(["bg-tag-teal", "text-tag-teal-foreground", "border-transparent"]),
    );
    expect(tagged.filter((name) => /error/u.test(name))).toEqual([]);
    expect(
      classes({ color: "blue" }).filter((name) =>
        /^(?:bg|text|border)-(?:primary|secondary)/u.test(name),
      ),
    ).toEqual([]);
  });
});
