// The turn columns' layout rules (`dock-turn-columns.tsx`): which size each turn's column has,
// where the row scrolls to, and which turn has the focus.
//
// Example: six turns in a view 1,200 px wide with the last focused. The last is full, the fifth a
// card (232 px), and the fourth becomes a card too, since the row still fits; the first three
// stay spines (40 px). The row then leaves 112 px, which the full column takes: 552 px wide.

/** A column's size: the focused turn is full, its neighbours are cards, the rest are spines. */
export type DockColumnSize = "spine" | "card" | "full";

/** Each size's width in px; the full column's is its least (`dockColumnWidths`). */
const COLUMN_WIDTH: Readonly<Record<DockColumnSize, number>> = {
  spine: 40,
  card: 232,
  full: 440,
};
/** The full column's most, px: it takes the room the row leaves it up to here. */
const FULL_MOST = 696;
/** The full column's width the card makes room for while it still grows with the turns, px. */
const FULL_WIDE = 640;
/** The card's least width, px: one turn's full column at its most. */
const CARD_LEAST = 720;
/** The gap between columns and the row's padding at each end, px. */
const COLUMN_GAP = 8;
const ROW_PAD = 12;

/** The most cards beside the full column that the dock's card widens for. */
const WIDENING_CARDS = 4;

/**
 * The width the dock's card wants for `count` turns: the row with one turn full, 640 px wide, and
 * the others cards, from 720 px (one turn) up to the row of four cards beside a full column at its
 * least (1,424 px). So the card grows with the first turns and no further; turns past that are
 * spines, and the row scrolls.
 */
export function dockColumnsWantedWidth(count: number): number {
  const cards = Math.max(0, Math.min(count - 1, WIDENING_CARDS));
  const beside = cards * (COLUMN_GAP + COLUMN_WIDTH.card);
  const most = 2 * ROW_PAD + COLUMN_WIDTH.full + WIDENING_CARDS * (COLUMN_GAP + COLUMN_WIDTH.card);
  return Math.min(most, Math.max(CARD_LEAST, 2 * ROW_PAD + FULL_WIDE + beside));
}

/**
 * Each column's width in px in a view `view` px wide: a spine 40, a card 232, and the full column
 * 440 plus the room the row leaves in the view, up to 696. A row that overflows leaves none.
 */
export function dockColumnWidths(sizes: readonly DockColumnSize[], view: number): number[] {
  const spare = Math.max(0, view - rowWidth(sizes));
  return sizes.map((size) =>
    size === "full" ? Math.min(FULL_MOST, COLUMN_WIDTH.full + spare) : COLUMN_WIDTH[size],
  );
}

/** The row's width for these sizes with the full column at its least, gaps and end padding included. */
function rowWidth(sizes: readonly DockColumnSize[]): number {
  let total = 2 * ROW_PAD + Math.max(0, sizes.length - 1) * COLUMN_GAP;
  for (const size of sizes) total += COLUMN_WIDTH[size];
  return total;
}

/**
 * Each column's size while the one at `focus` has the focus, in a view `view` px wide: the
 * focused turn is full and the turns beside it are cards, whatever the width; then, nearest
 * first and the later turn before the earlier one, a spine becomes a card while the row still
 * fits the view. The rest stay spines.
 */
export function dockColumnSizes(count: number, focus: number, view: number): DockColumnSize[] {
  const sizes: DockColumnSize[] = Array.from({ length: count }, () => "spine");
  if (focus < 0 || focus >= count) return sizes;
  sizes[focus] = "full";
  let total = rowWidth(sizes);
  const grows = COLUMN_WIDTH.card - COLUMN_WIDTH.spine;
  for (let away = 1; away < count; away += 1)
    for (const index of [focus + away, focus - away]) {
      if (index < 0 || index >= count) continue;
      if (away > 1 && total + grows > view) return sizes;
      sizes[index] = "card";
      total += grows;
    }
  return sizes;
}

/**
 * The row's scroll offset that shows the focused column in a view `view` px wide: the row's end
 * for the last turn (the live edge), else the column centred, within the row's range.
 */
export function dockColumnsScroll(
  sizes: readonly DockColumnSize[],
  focus: number,
  view: number,
): number {
  let left = ROW_PAD;
  for (let index = 0; index < focus; index += 1) left += COLUMN_WIDTH[sizes[index]!] + COLUMN_GAP;
  const end = Math.max(0, rowWidth(sizes) - view);
  if (focus >= sizes.length - 1) return end;
  return Math.min(end, Math.max(0, left + COLUMN_WIDTH.full / 2 - view / 2));
}

/** The person's pick of a column: its turn's key, the last turn's then, and the sends by then. */
export interface DockColumnsPick {
  readonly key: string;
  readonly last: string | undefined;
  readonly sends: number;
}

/**
 * The turn the columns focus: the person's pick until a new last turn arrives or a message is sent
 * (`sends`, the count of messages sent so far, passes the pick's), else the last.
 */
export function dockColumnsFocus(
  keys: readonly string[],
  picked: DockColumnsPick | null,
  sends: number,
): string | undefined {
  const last = keys.at(-1);
  return picked !== null &&
    picked.last === last &&
    picked.sends === sends &&
    keys.includes(picked.key)
    ? picked.key
    : last;
}
