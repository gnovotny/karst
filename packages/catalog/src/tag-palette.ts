/**
 * The tag palette: the hues of the `--tag-<hue>` / `--tag-<hue>-foreground` theme tokens
 * (`theme.css`), in the order categorical colors are handed out. `Badge` takes a hue as `color`;
 * enum values, `CategoryBar` segments and chart series take their colors by position.
 */
export const TAG_HUES = [
  "blue",
  "green",
  "amber",
  "purple",
  "teal",
  "orange",
  "pink",
  "red",
  "gray",
] as const;

export type TagHue = (typeof TAG_HUES)[number];

/**
 * The hue at a position in the palette. Positions past the last hue start again from the first:
 * position 9 is the hue of position 0.
 */
export function tagHueAt(position: number): TagHue {
  if (!Number.isSafeInteger(position) || position < 0)
    throw new RangeError(`tag palette position must be a non-negative integer, got ${position}`);
  return TAG_HUES[position % TAG_HUES.length]!;
}

/** Palette hues keyed by value, such as an enum field's value colors: `[{ value: "open", color: "blue" }]`. */
export type ValueColors<T extends string = string> = readonly {
  readonly value: T;
  readonly color: TagHue;
}[];

/** The hue `colors` gives `value`; undefined for a value without one. */
export function valueColor<T extends string>(
  colors: ValueColors<T> | undefined,
  value: T,
): TagHue | undefined {
  return colors?.find((entry) => entry.value === value)?.color;
}
