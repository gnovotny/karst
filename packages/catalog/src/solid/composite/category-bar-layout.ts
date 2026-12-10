import { TAG_HUES, tagHueAt, type TagHue } from "../../tag-palette";

type CategoryBarSegment = {
  readonly label: string;
  readonly value: number;
  readonly color?: TagHue;
};

type CategoryBarLayoutSegment = {
  readonly label: string;
  readonly hue: TagHue;
  /** The segment's share of the total, from 0 to 1. Zero when the total is zero. */
  readonly share: number;
};

/**
 * Shares and hues for the segments, in input order. A value that is negative or not finite counts
 * as zero. A segment without a color takes the palette hue of its position in `segments`, so a
 * zero-value segment keeps its hue and its position.
 */
function categoryBarLayout(
  segments: readonly CategoryBarSegment[],
): readonly CategoryBarLayoutSegment[] {
  const values = segments.map((segment) =>
    Number.isFinite(segment.value) && segment.value > 0 ? segment.value : 0,
  );
  const total = values.reduce((sum, value) => sum + value, 0);
  return segments.map((segment, position) => ({
    label: segment.label,
    hue:
      segment.color !== undefined && TAG_HUES.includes(segment.color)
        ? segment.color
        : tagHueAt(position),
    share: total > 0 ? values[position]! / total : 0,
  }));
}

export { categoryBarLayout };
export type { CategoryBarLayoutSegment, CategoryBarSegment };
