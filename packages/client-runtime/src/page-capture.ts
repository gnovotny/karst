/**
 * Send-time page capture: one bounded page-context snapshot of the project document, built from
 * the page's runtime observation and its DOM when a message is submitted. Nothing scans the page between messages.
 *
 * Problem. A Tasks page renders ten rows through the same catalog cells, inside a document that
 * also holds Helm's panel, its popovers and the programs Helm's workspace mounts. A useful
 * snapshot names the mounted components and the source of each rendered element with its visible
 * text, and nothing of Helm.
 *
 * Rows. The walk covers the application mount, then body-level portal content outside it:
 * - an authored intrinsic is one row with its own text (its direct text nodes);
 * - package output resolves to its authored use: the use's root element is one row holding the
 *   visible text of every descendant that resolves to the same use and path, except that an
 *   element with `role="alert"` (a form's failed action) starts a row of its own there, so the
 *   text before it does not leave its message cut at the row bound;
 * - an element that resolves `unavailable` is one row with its own text; one without text is left
 *   out. Every unavailable element marks the snapshot incomplete (`unregistered-node`,
 *   or `unresolved-node` for the other reasons), kept or not, so a compiled
 *   page without runtime tracking is never read as complete. The exception is a text-less
 *   `unregistered-node` element outside the mount: the region around Helm's toast list (on the body
 *   of every author document) and the positioner around each open Helm overlay would otherwise mark
 *   a healthy page incomplete;
 * - outside the mount, an unregistered element that is visually hidden (a box of more than 0 and
 *   at most 1 by 1 clipping its overflow and itself, `visuallyHidden`) is left out with its
 *   subtree, no row and no count:
 *   it is for assistive technology only. Kobalte's live announcer, a `[data-live-announcer]` region
 *   on the body that a number field, select or combobox writes its value into, would otherwise be
 *   a stray text row and mark a whole page incomplete. A visible region keeps its row;
 * - text-less exact rows (a checkbox cell in each of 100 rows) are kept once per
 *   source and viewport state: repeating them adds bytes, not information.
 *
 * Rows and cells. A catalog table of plants is one row of the capture, its use's, and its text read
 * `Name Pot size Price Boston fern 6 inch 15.00 Lavender 4 inch`: no record ends anywhere and an
 * empty cell leaves no trace. So a table or a list in package output keeps the rows and cells its
 * markup declares (`declared`), one line of text a row (`Line`):
 * - the element that contains a row element decides, not who rendered the row. The container is
 *   the row's parent element, or that element's parent when the parent groups rows (`rowGroup`).
 *   When the container is package output, the row is a line of the container's row of the capture,
 *   its host: a row the package renders itself, the root of a use (a `TableRow` under a `Table`),
 *   and an authored `<tr>` in a package table alike. In an authored container a row is no line;
 * - every row of the capture under the row element keeps its text and its site: a line is a second
 *   reading of what the page shows in that row, so a cell another use or an authored element fills
 *   does not read empty. Only text of the host's own rendering under its row element is in the line
 *   alone;
 * - under an open line an element that declares a cell starts a cell, and text outside every cell
 *   is a cell where it stands. A cell hidden by `visibility` takes its place empty (the browser
 *   lays it out) and a row hidden so is still a row of the cells that span it; one that takes no
 *   box (`display: none`, `hidden`) is none;
 * - a row whose host already has an open line (a table in a cell or a list in a list item of the
 *   same rendering) is text of that cell and its cells start none. A row whose host is another row
 *   of the capture opens its line there, and its text is in every line around it too;
 * - a cell over several columns leaves the others empty while a cell follows, and one over several
 *   rows is repeated in each: the cells after it stay under their headers. A row that shows no
 *   text is no line;
 * - each table or list of one rendering is a row of the capture of its own (`further`), at the
 *   same site and led by the text that stands before it, and text after its rows starts the next:
 *   a board's columns read `To do 2` and its cards, then `Doing 1` and its cards, and a first list
 *   past the row bound does not hide the second.
 * Such a row keeps its first `PAGE_CONTEXT_REGION_MAX_ROWS` lines and counts the rows past them
 * (`rows-bound`); a cell keeps `PAGE_CONTEXT_CELL_MAX_CHARS` characters and a line
 * `PAGE_CONTEXT_TEXT_MAX_CHARS`, a longer one ending in an ellipsis and counted (`text-bound`). A
 * row without cell elements (a list item) is one cell that keeps the line bound.
 * Cost: a start whose subtree declares no row (one `querySelector`) is walked without asking any
 * element what it declares, and so a row inside a shadow root is found only when its start
 * declares one outside it. In another start an element is asked under a row element with an open
 * line, or when its parent's or grandparent's row of the capture is package output; outside a
 * line, authored markup inside authored markup never is, and a row there starts nothing.
 *
 * Host structure (the mount element, Frames boundaries) is walked through without a row.
 * Hidden subtrees, a closed `<details>` element's content, executable elements and Helm and other
 * runtime roots are not walked; open shadow roots are walked as children of their host. Form
 * fields (`input`, `textarea`, `select`) and editable content contribute no text, so a row holds
 * no field value; raw HTML is never captured.
 *
 * Exclusion of Helm. Helm's own components register nothing, but a tool Helm's workspace mounts is
 * a program and registers like any other. Its subtree is not walked, and the instances,
 * program bases and portal rows kept are those of instance trees that render in the application
 * mount.
 *
 * Exclusion of chats. A chat is not the page it sends, and what it portals to the body carries no
 * mark of its own on an application's page: a tooltip, a picker, a dialog, the select inside a
 * classifier form. Each belongs to the root it was rendered from (`inPageCaptureExcludedRoot`), so
 * the same catalog overlay an author renders outside a chat stays the page.
 *
 * Observation. A capture for an app request (`targets`) adds the page's targets, the elements a
 * user can act on (`page-targets.ts`), each resolved as its element row is so both name one source
 * site, and returns the walk's handle map. A target carries its field's current value, a
 * secret-like field's only as filled. A send-time capture walks no targets. With the page's
 * tracking off there are none either: the capture is the route and the title.
 *
 * Caught errors. Each error an error boundary of the page shows its fallback for now
 * (`observation.caught()`), of an instance tree rendered in the mount, is a `caught` row naming the
 * component whose code threw and the one whose boundary caught it; at most
 * `PAGE_CONTEXT_MAX_CAUGHT`, the first caught.
 *
 * Bound. `encodePageContextV1` keeps explicit selections, targets, mounted instances, in-viewport
 * rows, then other rows, within `PAGE_CONTEXT_MAX_BYTES`, and counts what it cuts.
 */
import {
  encodePageContextV1,
  observationBasisKeyV1,
  PAGE_CONTEXT_CELL_MAX_CHARS,
  PAGE_CONTEXT_MAX_CAUGHT,
  PAGE_CONTEXT_REGION_MAX_ROWS,
  PAGE_CONTEXT_TEXT_MAX_CHARS,
  pageRegionTextV1,
  type MountedInstanceV1,
  type ObservationBasisV1,
  type ObservationResolutionV1,
  type ObservationUnavailableReasonV1,
  type PageContextIncompleteReasonV1,
  type PageContextSnapshotV1,
  type RenderedInstanceV1,
  type RuntimeObservationV1,
  type SourceOccurrenceV1,
  type UsePathV1,
} from "@karst/atlas";

import { PAGE_CAPTURE_EXCLUDED_ROOTS } from "./helm-document";
import type { ObservationHeadV1, PageObservationRuntime } from "./page-observation";
// The target walk imports this module's walk rules: each uses the other only inside a call.
import { collectPageTargetsV1 } from "./page-targets";

/**
 * Whether `element` is inside an excluded root, where it is mounted or, through each Solid portal,
 * where it was rendered: a portal's top-level nodes hold that place on `_$host`, as Solid's event
 * retargeting and `partial-preview-interaction.ts` read it. A select in a dialog of
 * `[data-conversation-questions]` climbs through both portals to that root; Helm's dock, portaled
 * into `[data-helm-dock]` from a Helm root portaled from the page's tree, is in its container.
 */
export function inPageCaptureExcludedRoot(element: Element): boolean {
  for (let at: Element | null = element; at !== null;) {
    if (at.matches(PAGE_CAPTURE_EXCLUDED_ROOTS)) return true;
    const host: Node | null | undefined = (at as Element & { readonly _$host?: Node | null })
      ._$host;
    if (host?.nodeType !== 1) {
      at = at.parentElement;
      continue;
    }
    if (at.parentElement?.closest(PAGE_CAPTURE_EXCLUDED_ROOTS) != null) return true;
    at = host as Element;
  }
  return false;
}
/**
 * Host structure inside the mount: the document host's mount element (`data-app-host`,
 * `project-document-host.ts`) and Frames boundaries (`data-fid`, the attribute Frames itself
 * recognizes a boundary by). Such an element that no instance registered (`unregistered-node`) is
 * not authored output, so it is neither a row nor counts as unobserved; its content is walked as
 * the content of the enclosing row. An authored element carrying either attribute is a row.
 */
export const PAGE_CAPTURE_HOST_STRUCTURE = "[data-app-host], [data-fid]";
/** Elements whose content is not rendered text. */
const EXECUTABLE = new Set(["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT"]);
/** Form fields: their text is a value or an option list, never captured. */
const FIELD = new Set(["INPUT", "TEXTAREA", "SELECT", "OPTION", "OPTGROUP", "DATALIST"]);

/** One explicit pick as the picker resolved it: no runtime instance, so it survives storage. */
export interface PageCaptureSelectionV1 {
  readonly resolution: ObservationResolutionV1;
  readonly text: string;
  /** The picked element's tag when it is package output inside its use's rendering, not its root; else null. */
  readonly part: string | null;
}

export interface PageCaptureInputV1 {
  readonly observation: RuntimeObservationV1<Node>;
  /** The project application mount (`div[data-project-application]`). */
  readonly root: Element;
  /** Explicit picks, resolved when they were made. */
  readonly selections: readonly PageCaptureSelectionV1[];
  /** False when automatic page context is off: route, title and the picks only. */
  readonly automatic: boolean;
  /**
   * True for an observation: the snapshot carries the page's targets and the answer their handle
   * map. Left out at Send: the snapshot's targets table is empty and no handle map is returned.
   */
  readonly targets?: boolean;
  /** Default `PAGE_CONTEXT_MAX_BYTES`. */
  readonly maxBytes?: number;
}

export interface PageCaptureV1 {
  readonly snapshot: PageContextSnapshotV1;
  readonly bytes: number;
  /**
   * Each target's handle (`t`) with its element, present exactly for a capture with `targets`:
   * empty when the capture walked none (tracking or automatic context off). It holds every target
   * the walk found, also those the snapshot's bound cut.
   */
  readonly handles?: ReadonlyMap<number, Element>;
}

/** A walked row: text accumulates until it exceeds the per-row bound, so the encoder counts the cut. */
interface Row {
  readonly resolution: ObservationResolutionV1;
  readonly inViewport: boolean;
  /** Package output: its descendants with the same key join this row. */
  readonly key: string | null;
  text: string;
  /** Decided once the row's subtree is walked. */
  kept: boolean;
  /** Its lines, the rows of `container` that show text, cells joined by tabs. */
  lines?: string[];
  /** The table or list `lines` are rows of; null for rows without a parent element. */
  container?: Element | null;
  /** Rows with text past the line bound, and cells and lines cut. */
  cutRows?: number;
  cuts?: number;
  // On the first row of a rendering of package output, the one its elements join:
  /** The rendering's further rows, in document order: text and lines go to the last. */
  more?: Row[];
  /** The line of the row element the walk is inside, if any. */
  line?: Line | null;
  /** Cells of earlier rows of row group `group` that span into later ones, by column. */
  spans?: { readonly group: Element | null; readonly columns: (Span | undefined)[] };
}

/** A cell that spans rows: the rows it still fills, and its text. */
interface Span {
  left: number;
  text: string;
}

/** One row element's line while its subtree is walked. */
interface Line {
  /** The rendering the row element is a line of, and the row of it that takes the line. */
  readonly host: Row;
  readonly row: Row;
  readonly container: Element | null;
  /** The line of another rendering's row around this one: text here is in its cell too. */
  readonly outer: Line | null;
  /** False past the row's line bound: the line only learns whether its row element shows text. */
  readonly kept: boolean;
  text: string;
  shows: boolean;
  /** Cells started, and the columns they take. */
  cells: number;
  column: number;
  /** Whether text joins the last cell: inside a cell element, or after text outside one. */
  joins: boolean;
  /** Where the last cell starts and its characters; the cell, then the line, takes no more once cut. */
  start: number;
  width: number;
  cellCut: boolean;
  full: boolean;
  /** The line's only cell is text outside a cell element: it keeps the line bound until a cell follows. */
  wide: boolean;
  /** Empty cells owed before the next cell: the further columns of the last one. */
  owed: number;
  /** Cells of this row that span into later rows; `spanned` the one being walked. */
  readonly spanning: { readonly column: number; readonly columns: number; readonly span: Span }[];
  spanned: Span | null;
}

/** The row element the cells below belong to; `line` null for a row element that opened no line. */
interface RowFrame {
  readonly line: Line | null;
  inCell: boolean;
}

/** The element's tag in upper case, HTML or SVG alike (an SVG `<script>`'s `tagName` is lower case). */
const tagOf = (element: Element): string => element.localName.toUpperCase();

export const editable = (element: Element): boolean =>
  element.hasAttribute("contenteditable") && element.getAttribute("contenteditable") !== "false";

/** The children that render: a closed `<details>` renders only its `<summary>`; an open shadow root's content. */
export function* renderedChildren(element: Element): Generator<Element> {
  const closed = tagOf(element) === "DETAILS" && !(element as HTMLDetailsElement).open;
  for (let child = element.firstElementChild; child !== null; child = child.nextElementSibling) {
    if (!closed || tagOf(child) === "SUMMARY") yield child;
  }
  const shadow = element.shadowRoot;
  if (shadow !== null)
    for (let child = shadow.firstElementChild; child !== null; child = child.nextElementSibling)
      yield child;
}

/** Direct text renders unless the element is a closed `<details>`. */
const rendersOwnText = (element: Element): boolean =>
  tagOf(element) !== "DETAILS" || (element as HTMLDetailsElement).open;

const TEXT_LIMIT = PAGE_CONTEXT_TEXT_MAX_CHARS + 1;

const collapsed = (text: string): string => text.replace(/\s+/gu, " ").trim();

/** Adds collapsed text to a row's own text, kept one character past its bound. */
function append(row: { text: string }, whole: string): void {
  if (whole === "" || row.text.length >= TEXT_LIMIT) return;
  row.text = (row.text === "" ? whole : `${row.text} ${whole}`).slice(0, TEXT_LIMIT);
}

/** An alert inside package output starts a row of its own (`walk`); `role` is a token list. */
const ALERT = "[role~=alert]";

/** Rows a start may declare: the gate of every row and cell check below it. */
const ROWS = "tr, li, [role=row], [role=listitem], [role=option]";

const DECLARING_ROLES = new Map<string, "row" | "cell" | null>([
  ["row", "row"],
  ["listitem", "row"],
  ["option", "row"],
  ["cell", "cell"],
  ["gridcell", "cell"],
  ["columnheader", "cell"],
  ["rowheader", "cell"],
  ["presentation", null],
  ["none", null],
]);
const DECLARING_TAGS = new Map<string, "row" | "cell">([
  ["tr", "row"],
  ["li", "row"],
  ["td", "cell"],
  ["th", "cell"],
]);
/**
 * What `element`'s markup declares it to be in a table or a list: a row (`tr`, `li`, the roles
 * `row`, `listitem` and `option`), a cell (`th`, `td`, the roles `cell`, `gridcell`,
 * `columnheader` and `rowheader`) or neither. A role among these decides over the tag, and so
 * does `presentation` or `none`, which declares the element to be layout.
 */
function declared(element: Element): "row" | "cell" | null {
  const role = element.getAttribute("role");
  const byRole = role === null ? undefined : DECLARING_ROLES.get(role);
  return byRole === undefined ? (DECLARING_TAGS.get(element.localName) ?? null) : byRole;
}

const ROW_GROUPS = new Set(["thead", "tbody", "tfoot"]);
/**
 * Whether `element` groups rows of a table: its parent is then what contains them. `thead`,
 * `tbody` and `tfoot` do whatever their role (a presentational one would otherwise split its
 * table in two and be the container of its rows), and so does the role `rowgroup`.
 */
function rowGroup(element: Element | null): element is Element {
  return (
    element !== null &&
    (ROW_GROUPS.has(element.localName) || element.getAttribute("role") === "rowgroup")
  );
}

/** The row of `host`'s rendering that takes its text and lines now: the last. */
const last = (host: Row): Row =>
  host.more === undefined ? host : host.more[host.more.length - 1]!;

/** The first `max` code units of `text`, less a high surrogate the cut would leave alone. */
function clip(text: string, max: number): string {
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/** Adds `piece` to the line within its bound; past it the line ends in an ellipsis and takes no more. */
function put(line: Line, piece: string): void {
  if (line.full) return;
  if (line.text.length + piece.length <= PAGE_CONTEXT_TEXT_MAX_CHARS) {
    line.text += piece;
    return;
  }
  line.text = `${clip(line.text + piece, PAGE_CONTEXT_TEXT_MAX_CHARS - 1)}…`;
  line.full = true;
  line.row.cuts = (line.row.cuts ?? 0) + 1;
}

/** A cell follows text that kept the line bound: the text is a cell beside it, within the cell bound. */
function narrow(line: Line): void {
  line.wide = false;
  if (line.text.length <= PAGE_CONTEXT_CELL_MAX_CHARS) return;
  line.text = `${clip(line.text, PAGE_CONTEXT_CELL_MAX_CHARS - 1)}…`;
  if (!line.cellCut) line.row.cuts = (line.row.cuts ?? 0) + 1;
}

/** Starts a cell of `line` holding `text`, taking `columns` columns. */
function cell(line: Line, text: string, columns: number): void {
  if (line.cells > 0) {
    if (line.wide) narrow(line);
    put(line, "\t");
  }
  line.cells += 1;
  line.column += columns;
  line.start = line.text.length;
  line.width = 0;
  line.cellCut = false;
  put(line, text);
}

/**
 * The cells that stand before the line's next one: the empty columns the last cell spans, then
 * the cells of earlier rows that span into this row at the next column.
 */
function before(line: Line): void {
  for (; line.owed > 0; line.owed -= 1) cell(line, "", 0);
  const columns = line.host.spans?.columns;
  if (columns === undefined) return;
  for (let span = columns[line.column]; span !== undefined; span = columns[line.column])
    cell(line, span.text, 1);
}

/**
 * Text shown under the line's row: into its last cell, or a cell of its own outside every cell.
 * Text that starts the line outside a cell is the whole line of a row without cell elements (a
 * list item: an author, a time and a comment), so it keeps the line bound while no cell follows.
 */
function lineText(line: Line, text: string): void {
  line.shows = true;
  if (!line.kept || line.full) return;
  if (!line.joins) {
    before(line);
    cell(line, "", 1);
    line.joins = true;
    line.wide = line.cells === 1;
  }
  if (line.cellCut) return;
  const max = line.wide ? PAGE_CONTEXT_TEXT_MAX_CHARS : PAGE_CONTEXT_CELL_MAX_CHARS;
  const piece = line.width > 0 ? ` ${text}` : text;
  if (line.width + piece.length <= max) {
    put(line, piece);
    line.width += piece.length;
    return;
  }
  // The cell's first characters, an ellipsis in the place of the last.
  const whole = line.text.slice(line.start) + piece;
  line.text = line.text.slice(0, line.start);
  put(line, `${clip(whole, max - 1)}…`);
  line.cellCut = true;
  line.row.cuts = (line.row.cuts ?? 0) + 1;
}

/** How many columns or rows a cell spans, as its markup says; 1 when it says nothing usable. */
function spanOf(element: Element, name: "colspan" | "rowspan", most: number): number {
  const written = element.getAttribute(name) ?? element.getAttribute(`aria-${name}`);
  if (written === null) return 1;
  const count = Number(written);
  // `rowspan="0"` spans the rest of its row group.
  if (name === "rowspan" && count === 0) return most;
  return Number.isInteger(count) && count > 1 ? Math.min(count, most) : 1;
}

/**
 * Opens the line of a row element of `container`, whose parent is `group`: a line of `row`, the
 * last row of `host`'s rendering.
 */
function openLine(
  host: Row,
  row: Row,
  group: Element | null,
  container: Element | null,
  outer: Line | null,
): Line {
  // A cell spans rows of its own row group only.
  if (host.spans !== undefined && host.spans.group !== group) host.spans = undefined;
  return (host.line = {
    host,
    row,
    container,
    outer,
    kept: (row.lines?.length ?? 0) < PAGE_CONTEXT_REGION_MAX_ROWS,
    text: "",
    shows: false,
    cells: 0,
    column: 0,
    joins: false,
    start: 0,
    width: 0,
    cellCut: false,
    full: false,
    wide: false,
    owed: 0,
    spanning: [],
    spanned: null,
  });
}

/** Starts the cell `element` declares in `line`. */
function openCell(line: Line, element: Element): void {
  line.joins = true;
  if (!line.kept) return;
  before(line);
  const columns = spanOf(element, "colspan", PAGE_CONTEXT_TEXT_MAX_CHARS);
  const column = line.column;
  cell(line, "", columns);
  line.owed = columns - 1;
  const rows = spanOf(element, "rowspan", PAGE_CONTEXT_REGION_MAX_ROWS);
  if (rows === 1) return;
  // Its text is read when the cell ends.
  line.spanned = { left: rows - 1, text: "" };
  line.spanning.push({ column, columns, span: line.spanned });
}

/** Ends a cell an element declared: text after it is a cell of its own. */
function closeCell(line: Line): void {
  line.joins = false;
  if (line.spanned === null) return;
  // The cell's text, for the rows it spans into; a line cut before the cell holds none of it.
  line.spanned.text = line.text.slice(line.start) || (line.full ? "…" : "");
  line.spanned = null;
}

/** A row of the grid has passed: each cell that spans into later rows has filled one more. */
function passRow(columns: (Span | undefined)[]): void {
  for (const [column, span] of columns.entries())
    if (span !== undefined && (span.left -= 1) === 0) columns[column] = undefined;
}

/**
 * Ends the line of a row element whose parent is `group`: a row that shows text is one of its
 * row's lines, or counted past their bound.
 */
function closeLine(line: Line, group: Element | null): void {
  const { host, row } = line;
  host.line = null;
  if (line.kept) {
    // Cells of earlier rows that span into this one after its last cell; then each has filled a row.
    line.owed = 0;
    before(line);
    const columns = host.spans?.columns ?? [];
    passRow(columns);
    for (const { column, columns: width, span } of line.spanning)
      for (let at = 0; at < width; at += 1)
        columns[column + at] = at === 0 ? span : { left: span.left, text: "" };
    if (line.spanning.length > 0 && host.spans === undefined) host.spans = { group, columns };
  }
  if (!line.shows) return;
  row.container = line.container;
  if (line.kept) (row.lines ??= []).push(line.text);
  else row.cutRows = (row.cutRows ?? 0) + 1;
}

/** The element's direct text nodes. */
function ownText(element: Element): string {
  let text = "";
  for (let child = element.firstChild; child !== null; child = child.nextSibling) {
    if (child.nodeType === 3) text += ` ${(child as Text).data}`;
  }
  return text;
}

function occurrenceKey(occurrence: SourceOccurrenceV1): string {
  const container = occurrence.site.container;
  const declaration =
    container.kind === "module"
      ? `m\0${container.modulePath}`
      : container.declaration.scope === "module"
        ? `d\0${container.declaration.modulePath}\0${container.declaration.localName}`
        : `c\0${container.declaration.modulePath}\0${container.declaration.componentName}\0${container.declaration.localName}`;
  return `${occurrence.kind}\0${observationBasisKeyV1(occurrence.basis)}\0${declaration}\0${occurrence.site.siteId}`;
}

const pathKey = (path: UsePathV1): string =>
  `${path.links.map(occurrenceKey).join("\u0001")}\0${path.end ?? ""}`;

/** The key package output shares with its use's root row; null for a row of its own. */
function regionKey(resolution: ObservationResolutionV1): string | null {
  return resolution.kind === "exact" && resolution.occurrence.kind === "component-use"
    ? `${occurrenceKey(resolution.occurrence)}\0${pathKey(resolution.uses)}`
    : null;
}

/** Not rendered. `aria-hidden` is not hiding: a modal dialog sets it on the whole page behind it. */
function hidden(element: Element, view: Window): boolean {
  if (element.hasAttribute("hidden")) return true;
  const style = view.getComputedStyle(element);
  return (
    style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse"
  );
}

/** Hidden by `visibility` alone: not rendered, and laid out where it stands. */
function hiddenInPlace(element: Element, view: Window): boolean {
  if (element.hasAttribute("hidden")) return false;
  const style = view.getComputedStyle(element);
  return (
    style.display !== "none" && (style.visibility === "hidden" || style.visibility === "collapse")
  );
}

/**
 * Visually hidden: a real box of at most 1x1 that clips what overflows it and clips itself with
 * `clip` or `clip-path`, the screen-reader-only pattern (`sr-only`; Kobalte's
 * `visuallyHiddenStyles` sets both, measured 0.98 to 1 across zoom levels). `overflow` alone does
 * not clip a `position: fixed` descendant, and a 0x0 box can be an absolute wrapper whose children
 * are all out of flow: in both, what it holds may be drawn, so neither is this pattern.
 */
function visuallyHidden(element: Element, view: Window): boolean {
  const rect = element.getBoundingClientRect();
  if (!(rect.width > 0 && rect.width <= 1 && rect.height > 0 && rect.height <= 1)) return false;
  const style = view.getComputedStyle(element);
  // The shorthand: one value, or the two axes' (a `visible` axis computes to `auto` beside a
  // clipped one, so `visible` here means neither axis clips).
  if ((style.overflow || "visible").split(" ").includes("visible")) return false;
  const clip = style.clip || "auto";
  const clipPath = style.clipPath || "none";
  return clip !== "auto" || clipPath !== "none";
}

export function inViewport(element: Element, view: Window): boolean {
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 && rect.height <= 0) return false;
  return (
    rect.bottom > 0 && rect.right > 0 && rect.top < view.innerHeight && rect.left < view.innerWidth
  );
}

/**
 * Whether the walk leaves `element` and its subtree out: executable content, an excluded root or
 * an element that is not rendered. The target walk (`page-targets.ts`) runs under the same rule.
 */
export function pageCaptureSkips(element: Element, view: Window): boolean {
  return (
    EXECUTABLE.has(tagOf(element)) ||
    element.matches(PAGE_CAPTURE_EXCLUDED_ROOTS) ||
    hidden(element, view)
  );
}

/**
 * Body-level content outside the mount, where portals render: each child of the body that neither
 * holds `root` nor belongs to an excluded root (Helm, chats and what they portal are never walked).
 */
export function* portalStarts(root: Element): Generator<Element> {
  for (
    let child = root.ownerDocument.body.firstElementChild;
    child !== null;
    child = child.nextElementSibling
  ) {
    if (!child.contains(root) && !inPageCaptureExcludedRoot(child)) yield child;
  }
}

/**
 * Walks each of `starts` and appends their rows in document order; `keep` decides, once a row's subtree is
 * walked, whether it stays. Each unavailable element is counted in `unobserved`, kept or not, except
 * with `portal` a text-less `unregistered-node` element; with `portal` a visually hidden
 * `unregistered-node` element is not walked at all.
 */
function walk(
  starts: Iterable<Element>,
  observation: RuntimeObservationV1<Node>,
  view: Window,
  rows: Row[],
  keep: (row: Row) => boolean,
  unobserved: Map<PageContextIncompleteReasonV1, number>,
  portal: boolean,
): void {
  // Whether the start being walked declares any row: without one, no element is asked.
  let rowed = false;
  // Whether it holds an alert: without one, no element of package output is matched against it.
  let alerted = false;
  /** A further row of `host`'s rendering, where `at` stands: the one its text and lines go to now. */
  const further = (host: Row, at: Element): Row => {
    const row: Row = {
      resolution: host.resolution,
      inViewport: inViewport(at, view),
      key: host.key,
      text: "",
      kept: false,
    };
    rows.push(row);
    (host.more ??= []).push(row);
    return row;
  };
  /**
   * `parent` and `grand`: the rows of the capture the element's parent and grandparent are in, a
   * rendering's first row for package output. `within`: the nearest row element around that was
   * asked; `around`: the line text here is shown in.
   */
  const visit = (
    element: Element,
    parent: Row | null,
    grand: Row | null,
    textless: boolean,
    within: RowFrame | null,
    around: Line | null,
  ): void => {
    // An element is asked what it declares under a row element with an open line (its cells are
    // the line's, whatever stands between: an authored `<tr>` in an authored `<tbody>` of a
    // package table), or when its parent's or grandparent's row is package output.
    const asked =
      rowed &&
      ((within !== null && within.line !== null) ||
        (parent !== null && parent.key !== null) ||
        grand?.key != null);
    if (pageCaptureSkips(element, view)) {
      // What `visibility` hides is laid out. Without a hidden cell's place the cells after it
      // would read under the wrong headers, and a hidden row is one of the rows a cell spans.
      const kind = asked ? declared(element) : null;
      if (kind === "cell") {
        if (
          within !== null &&
          within.line !== null &&
          !within.inCell &&
          hiddenInPlace(element, view)
        ) {
          openCell(within.line, element);
          closeCell(within.line);
        }
      } else if (kind === "row") {
        const group = element.parentElement;
        const spans = (rowGroup(group) ? grand : parent)?.spans;
        if (spans !== undefined && spans.group === group && hiddenInPlace(element, view))
          passRow(spans.columns);
      }
      return;
    }
    const resolution = observation.resolve(element);
    const unregistered =
      resolution.kind === "unavailable" && resolution.reason === "unregistered-node";
    if (unregistered && element.matches(PAGE_CAPTURE_HOST_STRUCTURE)) {
      for (const child of renderedChildren(element))
        visit(child, parent, grand, textless, within, around);
      return;
    }
    // Outside the mount, a visually hidden region no instance registered is for assistive
    // technology only (a live announcer): no row, and not counted.
    if (portal && unregistered && visuallyHidden(element, view)) return;
    const key = regionKey(resolution);
    let row: Row;
    // An alert (a form's failed action, a field's error) is a row of its own, so the rendering's
    // text before it does not use up the row bound it is read within.
    if (key !== null && parent?.key === key && !(alerted && element.matches(ALERT))) {
      row = parent;
    } else {
      row = { resolution, inViewport: inViewport(element, view), key, text: "", kept: false };
      rows.push(row);
    }
    // A row element opens a line of the rendering its container is in, unless that rendering has
    // a line open (a row inside a row). A row element that opens none keeps its cells out of the
    // line around it.
    let frame = within;
    let line = around;
    let opened: Line | null = null;
    let cellOf: Line | null = null;
    if (asked) {
      const kind = declared(element);
      if (kind === "row") {
        const group = element.parentElement;
        const grouped = rowGroup(group);
        const host = grouped ? grand : parent;
        if (host !== null && host.key !== null && (host.line ?? null) === null) {
          const container = grouped ? group.parentElement : group;
          let target = last(host);
          // The rows of another table or list are lines of a row of their own.
          if (target.container !== undefined && target.container !== container)
            target = further(host, container ?? element);
          line = opened = openLine(host, target, group, container, around);
        }
        frame = { line: opened, inCell: false };
      } else if (kind === "cell" && within !== null && within.line !== null && !within.inCell) {
        cellOf = within.line;
        within.inCell = true;
        openCell(cellOf, element);
      }
    }
    const noText = textless || FIELD.has(tagOf(element)) || editable(element);
    const texts = !noText && rendersOwnText(element);
    // Where rows are declared, the text of package output is read where it stands: it leads the
    // table or list after it.
    const placed = rowed && key !== null;
    if (texts && !placed && row.text.length < TEXT_LIMIT) append(row, collapsed(ownText(element)));
    if (resolution.kind === "unavailable") {
      const reason = incompleteReason(resolution.reason);
      if (!portal || reason !== "unregistered-node" || row.text !== "")
        unobserved.set(reason, (unobserved.get(reason) ?? 0) + 1);
    }
    if (!texts || (line === null && !placed)) {
      for (const child of renderedChildren(element)) visit(child, row, parent, noText, frame, line);
    } else {
      // Text and elements are read in the order they stand, so a cell is where its row shows it.
      // The text is each line's around it, and the row's own unless the row has a line open: text
      // of a rendering under its own row element is the line's alone.
      for (let node = element.firstChild; node !== null; node = node.nextSibling) {
        if (node.nodeType === 1) visit(node as Element, row, parent, noText, frame, line);
        else if (node.nodeType === 3) {
          const text = collapsed((node as Text).data);
          if (text === "") continue;
          if (placed && (row.line ?? null) === null) {
            let target = last(row);
            // Text after a table's or a list's rows starts the next row.
            if (target.container !== undefined) target = further(row, element);
            append(target, text);
          }
          for (let at: Line | null = line; at !== null; at = at.outer) lineText(at, text);
        }
      }
      const shadow = element.shadowRoot;
      if (shadow !== null)
        for (let child = shadow.firstElementChild; child !== null; child = child.nextElementSibling)
          visit(child, row, parent, noText, frame, line);
    }
    if (cellOf !== null) {
      closeCell(cellOf);
      within!.inCell = false;
    }
    if (opened !== null) closeLine(opened, element.parentElement);
    if (row !== parent) {
      row.kept = keep(row);
      // A further row a table started whose rows show no text holds nothing.
      if (row.more !== undefined)
        for (const more of row.more)
          more.kept = (more.text !== "" || more.lines !== undefined) && keep(more);
    }
  };
  for (const start of starts) {
    rowed = start.matches(ROWS) || start.querySelector(ROWS) !== null;
    alerted = start.querySelector(ALERT) !== null;
    visit(start, null, null, false, null, null);
  }
}

/** Unavailable rows carry only text: one without text says nothing. */
const informative = (row: Row): boolean => row.resolution.kind !== "unavailable" || row.text !== "";

/** The incomplete marker an unavailable element counts under. */
function incompleteReason(reason: ObservationUnavailableReasonV1): PageContextIncompleteReasonV1 {
  return reason === "unregistered-node" ? reason : "unresolved-node";
}

/** A text-less exact row's identity as encoded: its source and use path, and its viewport state. */
function sourceRowKey(row: Row): string | null {
  if (row.text !== "" || row.lines !== undefined) return null;
  const resolution = row.resolution;
  switch (resolution.kind) {
    case "exact":
      return `e\0${occurrenceKey(resolution.occurrence)}\0${pathKey(resolution.uses)}\0${String(row.inViewport)}`;
    case "unavailable":
      return null;
  }
}

function resolutionBases(resolution: ObservationResolutionV1): readonly ObservationBasisV1[] {
  switch (resolution.kind) {
    case "exact":
      return [resolution.occurrence.basis, ...resolution.uses.links.map((link) => link.basis)];
    case "unavailable":
      return [];
  }
}

/**
 * Capture the project document once, for one submitted message or one app request (`targets`).
 * With `automatic` false only the route, title and explicit picks are carried; with the page's
 * tracking off no source row and no target is.
 */
export function capturePageContextV1(input: PageCaptureInputV1): PageCaptureV1 {
  const { observation, root } = input;
  const document = root.ownerDocument;
  const view = document.defaultView;
  if (view === null) throw new TypeError("page capture needs a document with a window");
  const route = `${view.location.pathname}${view.location.search}${view.location.hash}`;
  const base = {
    route,
    title: document.title,
    tracking: observation.tracking,
    selections: input.selections,
  };
  if (!input.automatic || !observation.tracking) {
    const encoded = encodePageContextV1(
      {
        ...base,
        automatic: input.automatic,
        bases: [],
        instances: [],
        elements: [],
        incomplete: [],
      },
      input.maxBytes,
    );
    return input.targets === true ? { ...encoded, handles: new Map() } : encoded;
  }

  // Mounted instance trees: an instance's tree is named by its outermost listed ancestor.
  const mounted = observation.instances();
  const parents = new Map<RenderedInstanceV1, RenderedInstanceV1 | null>(
    mounted.map((row) => [row.instance, row.parent]),
  );
  const treeOf = (instance: RenderedInstanceV1): RenderedInstanceV1 => {
    let at = instance;
    for (
      let parent = parents.get(at);
      parent !== undefined && parent !== null;
      parent = parents.get(at)
    )
      at = parent;
    return at;
  };
  const instanceOf = (resolution: ObservationResolutionV1): RenderedInstanceV1 | null =>
    resolution.kind === "unavailable" ? null : resolution.instance;

  const walked: Row[] = [];
  const unobserved = new Map<PageContextIncompleteReasonV1, number>();
  // The mount element is the host's, not authored output: its children start the walk.
  walk(renderedChildren(root), observation, view, walked, informative, unobserved, false);
  const trees = new Set<RenderedInstanceV1>();
  for (const row of walked) {
    const instance = row.kept ? instanceOf(row.resolution) : null;
    if (instance !== null) trees.add(treeOf(instance));
  }
  // Portal content outside the mount: rows of trees rendered in the mount, of module scope, and
  // unobserved output with text.
  walk(
    portalStarts(root),
    observation,
    view,
    walked,
    (row) => {
      if (row.resolution.kind === "unavailable") return row.text !== "";
      const instance = instanceOf(row.resolution);
      return instance === null || trees.has(treeOf(instance));
    },
    unobserved,
    true,
  );
  const seen = new Set<string>();
  const rows = walked.filter((row) => {
    if (!row.kept) return false;
    const key = sourceRowKey(row);
    if (key === null) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const instances: MountedInstanceV1[] = mounted.filter((row) => trees.has(treeOf(row.instance)));
  const referenced = new Set<string>();
  for (const row of instances) {
    for (const basis of [row.component.basis, ...row.uses.links.map((link) => link.basis)])
      referenced.add(observationBasisKeyV1(basis));
  }
  for (const row of rows) {
    for (const basis of resolutionBases(row.resolution))
      referenced.add(observationBasisKeyV1(basis));
  }
  // The project release always; a program mount when something kept is in it (a Helm tool is not).
  const bases = observation
    .bases()
    .filter((basis) => basis.kind === "project" || referenced.has(observationBasisKeyV1(basis)));
  const elements = rows.map((row) => ({
    resolution: row.resolution,
    text:
      row.lines === undefined
        ? row.text
        : pageRegionTextV1({ text: row.text, rows: row.lines, cut: row.cutRows ?? 0 }),
    inViewport: row.inViewport,
  }));
  const incomplete = [...unobserved].map(([reason, count]) => ({ reason, count }));
  // What the kept rows' lines leave out: rows past a region's bound, and cells and lines cut.
  const cutRows = rows.reduce((sum, row) => sum + (row.cutRows ?? 0), 0);
  if (cutRows > 0) incomplete.push({ reason: "rows-bound", count: cutRows });
  const cuts = rows.reduce((sum, row) => sum + (row.cuts ?? 0), 0);
  if (cuts > 0) incomplete.push({ reason: "text-bound", count: cuts });
  // What the app's error boundaries show a fallback for, in project instance trees rendered in the
  // mount. A program's boundary is not listed: its notice would name a project path.
  const shown = observation.caught();
  const listed = new Map(
    shown.length === 0
      ? []
      : instances
          .filter((row) => row.component.basis.kind === "project")
          .map((row) => [row.instance, row.component.declaration] as const),
  );
  const caught = shown
    .flatMap(({ instance, boundary, message }) => {
      const component = listed.get(instance);
      const at = listed.get(boundary);
      return component === undefined || at === undefined
        ? []
        : [{ component, boundary: at, message }];
    })
    .slice(0, PAGE_CONTEXT_MAX_CAUGHT);
  if (input.targets !== true)
    return encodePageContextV1(
      { ...base, bases, instances, elements, caught, incomplete },
      input.maxBytes,
    );

  // An observation: the target walk, each target resolved as its element row was.
  const found = collectPageTargetsV1({
    root,
    resolve: (element) => observation.resolve(element),
  });
  // The tree rule of the portal rows holds for targets: a control of an instance tree that does
  // not render in the mount (a Helm tool's overlay) is not the page's.
  const targets = found.targets.filter((target) => {
    const instance = instanceOf(target.resolution);
    return instance === null || trees.has(treeOf(instance));
  });
  const handles =
    targets.length === found.targets.length
      ? found.handles
      : new Map(targets.map((target) => [target.t, found.handles.get(target.t)!]));
  if (found.textCuts > 0) incomplete.push({ reason: "text-bound", count: found.textCuts });
  return {
    ...encodePageContextV1(
      { ...base, bases, instances, elements, targets, caught, incomplete },
      input.maxBytes,
    ),
    handles,
  };
}

/**
 * Resolve an explicitly picked element now, for storage with the draft: its resolution without the
 * runtime instance, its visible text (form fields and editable content excluded), and its tag when
 * it is a part inside package output (`part`). `resolution`
 * is the element's resolution when the caller already read it in this turn.
 */
export function resolvePagePickV1(
  observation: RuntimeObservationV1<Node>,
  element: Element,
  resolution: ObservationResolutionV1 = observation.resolve(element),
): PageCaptureSelectionV1 {
  const view = element.ownerDocument.defaultView;
  const row = { text: "" };
  if (view !== null) {
    const visit = (at: Element, textless: boolean): void => {
      if (EXECUTABLE.has(tagOf(at)) || hidden(at, view)) return;
      const noText = textless || FIELD.has(tagOf(at)) || editable(at);
      if (!noText && rendersOwnText(at) && row.text.length < TEXT_LIMIT)
        append(row, collapsed(ownText(at)));
      for (const child of renderedChildren(at)) visit(child, noText);
    };
    visit(element, false);
  }
  const stored: ObservationResolutionV1 =
    resolution.kind === "unavailable"
      ? resolution
      : Object.freeze({ ...resolution, instance: null });
  // Package output resolves to its use, as the capture's rows do: an element whose parent shares
  // its region is a part of that rendering, not its root.
  const region = regionKey(resolution);
  const parent = element.parentElement;
  const part =
    region !== null && parent !== null && regionKey(observation.resolve(parent)) === region
      ? element.localName
      : null;
  return Object.freeze({ resolution: stored, text: row.text, part });
}

/** The owner of a link's basis as the page knows it: the project, or a program (null: the page does not know which). */
export type PageLinkOwnerV1 =
  | { readonly kind: "project" }
  | { readonly kind: "program"; readonly programId: string | null };

/**
 * One link of a resolution's chain, for display (labels and chooser): an `element` occurrence
 * of the resolution or a `use` on its path, innermost first. `head` is what the running record's roster row names, undefined when it no longer holds the site.
 */
export interface PageLinkV1 {
  readonly role: "element" | "use";
  readonly occurrence: SourceOccurrenceV1;
  readonly head: ObservationHeadV1 | undefined;
  readonly owner: PageLinkOwnerV1;
}

/** The chain of a resolution, the element first, then uses innermost first; empty when it is unavailable. */
export function describePageLinksV1(
  observation: PageObservationRuntime,
  resolution: ObservationResolutionV1,
): readonly PageLinkV1[] {
  if (resolution.kind === "unavailable") return Object.freeze([]);
  const link = (role: PageLinkV1["role"], occurrence: SourceOccurrenceV1): PageLinkV1 =>
    Object.freeze({
      role,
      occurrence,
      head: observation.head(occurrence),
      owner:
        occurrence.basis.kind === "project"
          ? Object.freeze({ kind: "project" as const })
          : Object.freeze({
              kind: "program" as const,
              programId: observation.programMount(occurrence.basis)?.programId ?? null,
            }),
    });
  return Object.freeze([
    link("element", resolution.occurrence),
    ...resolution.uses.links.map((occurrence) => link("use", occurrence)),
  ]);
}
