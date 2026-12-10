// The row-and-column reading of the look-alike rule: "the total in the #1042 row" names one table
// cell, the one whose row shows "#1042" and whose column's header reads "Total", though its own
// text ("$250.00") is no request word.

/** An element as the row-and-column rule reads it. */
export interface CellNameElement {
  readonly key: string;
  /** The HTML element it renders: its tag, or a catalog component's root tag (`TableCell`: `td`). */
  readonly renders?: string;
  /** Its shown text, as words a request can spell. */
  readonly text?: string;
  /** The keys of the elements that hold it, nearest first. */
  readonly within: readonly string[];
}

const CELLS: ReadonlySet<string> = new Set(["td", "th"]);
const ROW_GROUPS: ReadonlySet<string> = new Set(["thead", "tbody", "tfoot"]);
/** A bare one- or two-digit number names a row's position as often as its text ("row 1"). */
const POSITION = /^\s*\d{1,2}\s*$/u;

/**
 * Whether the request names the table cell that is an element or holds it by its row and its
 * column: it spells (`spells`) the shown text of an element in another cell of the cell's row,
 * and the shown text of the cell at the same place in a header row of the same table (a row of
 * `th` cells only, with as many cells as the row). A bare one- or two-digit number is no row
 * text. `elements` gives every element, in source order, which orders a row's cells;
 * it is read once, on the first question.
 */
export function classifierCellNames(
  elements: () => readonly CellNameElement[],
  spells: (text: string) => boolean,
): (key: string) => boolean {
  let read:
    | {
        readonly byKey: ReadonlyMap<string, CellNameElement>;
        /** Each row's cells, in source order. */
        readonly cells: ReadonlyMap<string, readonly CellNameElement[]>;
        /** The elements inside each row that show a text. */
        readonly texts: ReadonlyMap<string, readonly CellNameElement[]>;
      }
    | undefined;
  const tables = () => {
    if (read !== undefined) return read;
    const all = elements();
    const byKey = new Map(all.map((element) => [element.key, element]));
    const cells = new Map<string, CellNameElement[]>();
    const texts = new Map<string, CellNameElement[]>();
    // An element's text is all the text it renders, so one that holds a row of a nested table
    // shows that table's texts too.
    const holdsRow = new Set(
      all.flatMap((element) => (element.renders === "tr" ? element.within : [])),
    );
    for (const element of all) {
      const parent = element.within[0];
      if (CELLS.has(element.renders ?? "") && parent !== undefined)
        cells.set(parent, [...(cells.get(parent) ?? []), element]);
      // A text counts for its nearest row only, not for the row of a table that nests its own.
      const row = element.within.find((holder) => byKey.get(holder)?.renders === "tr");
      if (
        element.text !== undefined &&
        !POSITION.test(element.text) &&
        row !== undefined &&
        element.renders !== "tr" &&
        !holdsRow.has(element.key)
      )
        texts.set(row, [...(texts.get(row) ?? []), element]);
    }
    return (read = { byKey, cells, texts });
  };
  return (key) => {
    const { byKey, cells, texts } = tables();
    const renders = (at: string | undefined) =>
      at === undefined ? undefined : byKey.get(at)?.renders;
    const element = byKey.get(key);
    if (element === undefined) return false;
    const cell = [key, ...element.within].find((at) => CELLS.has(renders(at) ?? ""));
    const row = cell === undefined ? undefined : byKey.get(cell)!.within[0];
    if (cell === undefined || row === undefined || renders(row) !== "tr") return false;
    const rowCells = cells.get(row)!;
    const column = rowCells.findIndex((other) => other.key === cell);
    /** A row's nearest table: its nearest holder that is no row group. */
    const tableOf = (of: string) =>
      byKey.get(of)!.within.find((at) => !ROW_GROUPS.has(renders(at) ?? ""));
    const table = tableOf(row);
    if (table === undefined) return false;
    const headed = [...cells].some(([other, own]) => {
      if (other === row || renders(other) !== "tr" || tableOf(other) !== table) return false;
      // Cell for cell: a span (`colSpan`, or a `rowSpan` from the row above) changes a row's cell
      // count, so a row of another count than the header's may not line up with it.
      const heading = own[column]?.text;
      return (
        own.length === rowCells.length &&
        own.every((head) => head.renders === "th") &&
        heading !== undefined &&
        spells(heading)
      );
    });
    return (
      headed &&
      (texts.get(row) ?? []).some(
        (other) => other.key !== cell && !other.within.includes(cell) && spells(other.text!),
      )
    );
  };
}
