// Tile placement for ImageGallery. Each row is justified: all its tiles share one height, chosen so
// that the tiles and the gaps between them run edge to edge across the column. More tiles in a row
// make it shorter, so a row starting at some tile has exactly one tile count whose height comes
// closest to `TILE_ROW_HEIGHT`; that count is where the row breaks. Tiles that run out before a
// row gets that short form the last row, which is justified only if the height it needs stays
// within `TRAILING_STRETCH` of the target and otherwise keeps the target height, flush left.

/** The height rows aim for, in CSS pixels (11.25rem): two or three landscape photos per row. */
export const TILE_ROW_HEIGHT = 180;
/** Horizontal and vertical space between tiles (0.5rem, as the unmeasured fallback uses). */
export const TILE_GAP = 8;
/** The last row is justified only while the height that takes is at most this multiple of the target. */
const TRAILING_STRETCH = 1.25;
/** Narrowest and widest proportions a tile takes: 3:5 portrait up to 5:2 panorama. */
const MIN_ASPECT = 0.6;
const MAX_ASPECT = 2.5;

/**
 * The proportions a tile takes for an image of `width` by `height` pixels, within 3:5 and 5:2.
 * A size that is zero, negative or not finite on either side gives a square.
 */
export function tileAspect(width: number, height: number): number {
  const usable = width > 0 && height > 0 && width < Infinity && height < Infinity;
  if (!usable) return 1;
  return Math.max(MIN_ASPECT, Math.min(width / height, MAX_ASPECT));
}

export interface TileBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** One row of the plan: tiles `start` up to (not including) `end`, at one height. */
type RowPlan = {
  readonly start: number;
  readonly end: number;
  readonly size: number;
  readonly justified: boolean;
};

/**
 * Plans rows over `ratios` across `span` pixels. `runningSum[k]` is the sum of the first `k`
 * ratios, so a row's height comes from two lookups rather than a running total.
 */
function planRows(
  ratios: readonly number[],
  runningSum: readonly number[],
  span: number,
): RowPlan[] {
  const total = ratios.length;
  const heightOf = (start: number, end: number): number =>
    (span - (end - start - 1) * TILE_GAP) / (runningSum[end]! - runningSum[start]!);
  const plan: RowPlan[] = [];
  for (let start = 0; start < total;) {
    // The smallest end at which the row is no taller than the target, or the end of the tiles.
    let end = start + 1;
    while (end < total && heightOf(start, end) > TILE_ROW_HEIGHT) end += 1;
    const reached = heightOf(start, end);
    if (reached > TILE_ROW_HEIGHT) {
      // Tiles ran out while the row was still taller than the target: the last row.
      const justified = reached <= TILE_ROW_HEIGHT * TRAILING_STRETCH;
      plan.push({ start, end, size: justified ? reached : TILE_ROW_HEIGHT, justified });
      break;
    }
    // Heights fall as tiles join, so the nearest one is at `end` or one tile before it. A tie
    // keeps the extra tile.
    const before = end - start > 1 ? heightOf(start, end - 1) : Infinity;
    const shorter = before - TILE_ROW_HEIGHT < TILE_ROW_HEIGHT - reached;
    plan.push(
      shorter
        ? { start, end: end - 1, size: before, justified: true }
        : { start, end, size: reached, justified: true },
    );
    start = shorter ? end - 1 : end;
  }
  return plan;
}

/**
 * Boxes for tiles of the given proportions across `width` pixels, in tile order, and the height
 * they take. Proportions that are not positive and finite count as square.
 */
export function layoutTileRows(
  aspects: readonly number[],
  width: number,
): { readonly boxes: readonly TileBox[]; readonly height: number } {
  if (aspects.length === 0 || !(width > 0)) return { boxes: [], height: 0 };
  const ratios = aspects.map((ratio) => (ratio > 0 && ratio < Infinity ? ratio : 1));
  const runningSum = [0];
  for (const ratio of ratios) runningSum.push(runningSum.at(-1)! + ratio);

  const placed: TileBox[] = [];
  let y = 0;
  for (const row of planRows(ratios, runningSum, width)) {
    // Edge k is where the k-th tile of the row starts, rounded to a whole pixel. Each tile ends one
    // gap before the next edge, so gaps are exactly even; a justified row's last tile ends at the
    // column's edge.
    const tall = Math.round(row.size);
    const edgeAt = (k: number) =>
      Math.round((runningSum[row.start + k]! - runningSum[row.start]!) * row.size + k * TILE_GAP);
    const last = row.end - row.start - 1;
    for (let k = 0; k <= last; k += 1) {
      const from = edgeAt(k);
      const to = row.justified && k === last ? width : edgeAt(k + 1) - TILE_GAP;
      placed.push({ left: from, top: y, width: to - from, height: tall });
    }
    y += tall + TILE_GAP;
  }
  return { boxes: placed, height: y - TILE_GAP };
}
