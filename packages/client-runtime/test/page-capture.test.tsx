// @vitest-environment jsdom
// The capture walk's rows and incomplete count (`page-capture.ts`): content outside the mount
// that no instance registered, and the rows and cells package output declares. jsdom has no
// layout, so boxes are stubbed with the sizes Chrome gives the same markup; the number field is the
// catalog's own, and its announcement Kobalte's.
import {
  decodePageContextV1,
  type ObservationResolutionV1,
  type PageContextSnapshotV1,
  type RuntimeObservationV1,
} from "@karst/atlas";
import { render, type JSX } from "@solidjs/web";
import { flush, For } from "solid-js";
import { afterEach, describe, expect, test, vi } from "vitest";

import {
  NumberField,
  NumberFieldGroup,
  NumberFieldInput,
  NumberFieldLabel,
} from "../../catalog/src/solid/ui/number-field";
import { capturePageContextV1 } from "../src/page-capture";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse()) dispose();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

/** `view` rendered in an application mount inside its host element; returns the mount. */
function application(view: () => JSX.Element): HTMLElement {
  const host = document.createElement("div");
  host.setAttribute("data-app-host", "");
  const root = document.createElement("div");
  root.setAttribute("data-project-application", "");
  host.append(root);
  document.body.append(host);
  cleanup.push(render(view, root));
  flush();
  return root;
}

const PROJECT = {
  kind: "project",
  versionId: `b3:${"1".repeat(32)}`,
  clientImageId: `b3:${"9".repeat(32)}`,
} as const;
const AUTHORED: ObservationResolutionV1 = {
  kind: "exact",
  occurrence: {
    kind: "intrinsic",
    basis: PROJECT,
    site: {
      container: {
        kind: "declaration",
        declaration: { scope: "module", modulePath: "src/app.tsx", localName: "App" },
      },
      siteId: "s1",
    },
  },
  instance: null,
  uses: { links: [], end: null },
};

/** Names the cases give the site of a use (`data-use="table"`), each standing for a site id. */
const NAMED = [
  "table",
  "header",
  "body",
  "row",
  "head",
  "cell",
  "header-row",
  "sizes",
  "data-table",
  "card",
  "item",
  "panel",
  "tree",
  "leaf",
  "listbox",
  "option",
];
const siteName = (siteId: string): string => NAMED[Number(siteId.slice(1)) - 100] ?? siteId;

/** A package component's use at site `site` of `App`: what its whole rendering resolves to. */
const use = (site: string): ObservationResolutionV1 => ({
  ...AUTHORED,
  occurrence: {
    ...AUTHORED.occurrence,
    kind: "component-use",
    site: {
      ...AUTHORED.occurrence.site,
      siteId: NAMED.includes(site) ? `s${String(100 + NAMED.indexOf(site))}` : site,
    },
  },
});

/** Calls of the observation's `resolve` during the last capture. */
let resolves = 0;

/**
 * Everything in the mount is authored output and nothing outside it is registered, except an
 * element marked `data-unregistered` or `data-registered`. An element marked `data-use` is the root
 * of a package component's rendering under the use at that site: it and what it holds resolve to
 * the use, down to an element marked `data-authored`, which is authored output again. The snapshot
 * is checked to be one the decoder admits and reads back exactly.
 */
function capture(root: Element) {
  const marked = (node: Node, name: string) =>
    node.nodeType === 1 && (node as Element).hasAttribute(name);
  const rendered = (node: Node): ObservationResolutionV1 => {
    const owner =
      node.nodeType === 1 ? (node as Element).closest("[data-use], [data-authored]") : null;
    const site = owner?.getAttribute("data-use");
    return site === null || site === undefined ? AUTHORED : use(site);
  };
  const observation = {
    tracking: true,
    bases: () => [PROJECT],
    resolve: (node: Node): ObservationResolutionV1 => {
      resolves += 1;
      return !marked(node, "data-unregistered") &&
        (marked(node, "data-registered") || root.contains(node))
        ? rendered(node)
        : { kind: "unavailable", reason: "unregistered-node" };
    },
    matches: () => [],
    instances: () => [],
    caught: () => [],
    subscribe: () => () => undefined,
  } as unknown as RuntimeObservationV1<Node>;
  resolves = 0;
  const { snapshot } = capturePageContextV1({ observation, root, selections: [], automatic: true });
  expect(decodePageContextV1(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot);
  return snapshot;
}

/**
 * Lays the document out: a box styled 1px by 1px (the visually hidden pattern) is 1x1, one styled
 * 0 by 0 is 0x0 (an absolute wrapper whose children are all out of flow), every other box visible.
 */
function layout(): void {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const { width: w, height: h } = (this as HTMLElement).style;
    const [width, height] =
      w === "1px" && h === "1px" ? [1, 1] : w === "0px" && h === "0px" ? [0, 0] : [100, 20];
    return {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      width,
      height,
      right: width,
      bottom: height,
      toJSON: () => ({}),
    };
  });
}

describe("content outside the mount that no instance registered", () => {
  test("a catalog number field's screen-reader announcement is no row and no incomplete count (#6526)", () => {
    layout();
    const root = application(() => (
      <NumberField>
        <NumberFieldLabel>In stock</NumberFieldLabel>
        <NumberFieldGroup>
          <NumberFieldInput />
        </NumberFieldGroup>
      </NumberField>
    ));
    const input = root.querySelector("input")!;
    input.focus();
    input.value = "4";
    input.dispatchEvent(new InputEvent("input", { bubbles: true, data: "4" }));
    flush();
    // Kobalte announced the value in its visually hidden region on the body, outside the mount.
    const announcer = document.querySelector("[data-live-announcer]")!;
    expect(announcer.parentElement).toBe(document.body);
    expect(announcer.textContent).toBe("4");

    const snapshot = capture(root);
    expect(snapshot.incomplete).toEqual([]);
    expect(snapshot.elements.flatMap((row) => (row.text === "" ? [] : [row.text]))).toEqual([
      "In stock",
    ]);
  });

  test("a visible region with text is still a row and still counted; an authored live region in the mount is a row", () => {
    layout();
    const root = application(() => <p aria-live="polite">Saved</p>);
    // A toast a script wrote on the body: a sighted user reads it.
    const toast = document.createElement("div");
    toast.setAttribute("aria-live", "polite");
    toast.textContent = "Order placed";
    // A 1x1 anchor that does not clip: what it holds is drawn outside it.
    const anchor = document.createElement("div");
    Object.assign(anchor.style, { position: "fixed", width: "1px", height: "1px" });
    anchor.append(Object.assign(document.createElement("div"), { textContent: "Copied" }));
    // A 0x0 clipping wrapper whose fixed child is drawn: no box of its own to hide anything.
    const wrapper = document.createElement("div");
    Object.assign(wrapper.style, {
      position: "absolute",
      overflow: "hidden",
      width: "0px",
      height: "0px",
    });
    const fixed = Object.assign(document.createElement("div"), { textContent: "Undo" });
    fixed.style.position = "fixed";
    wrapper.append(fixed);
    // A 1x1 box that clips its overflow but sets no clip: overflow does not clip a fixed child.
    const box = document.createElement("div");
    Object.assign(box.style, {
      position: "absolute",
      overflow: "hidden",
      width: "1px",
      height: "1px",
    });
    const toastInBox = Object.assign(document.createElement("div"), { textContent: "Added" });
    toastInBox.style.position = "fixed";
    box.append(toastInBox);
    document.body.append(toast, anchor, wrapper, box);

    const snapshot = capture(root);
    expect(snapshot.elements.map((row) => row.text)).toEqual([
      "Saved",
      "Order placed",
      "Copied",
      "Undo",
      "Added",
    ]);
    expect(snapshot.incomplete).toEqual([{ reason: "unregistered-node", count: 4 }]);
  });

  test("the rule holds only outside the mount and only for unregistered output", () => {
    layout();
    const hidden = {
      position: "absolute",
      overflow: "hidden",
      clip: "rect(0 0 0 0)",
      width: "1px",
      height: "1px",
    } as const;
    // In the mount, an unregistered visually hidden element is a row and counted as ever.
    const root = application(() => (
      <span data-unregistered="" style={hidden}>
        Loading
      </span>
    ));
    // Outside it, a registered one (authored screen-reader text in a portal) is a row.
    const label = Object.assign(document.createElement("span"), { textContent: "Close" });
    label.setAttribute("data-registered", "");
    Object.assign(label.style, hidden);
    document.body.append(label);

    const snapshot = capture(root);
    expect(snapshot.elements.map((row) => row.text)).toEqual(["Loading", "Close"]);
    expect(snapshot.incomplete).toEqual([{ reason: "unregistered-node", count: 1 }]);
  });
});

describe("package output that declares rows and cells", () => {
  /** The texts of the snapshot's rows that hold any, in order. */
  const texts = (root: Element) =>
    capture(root).elements.flatMap((row) => (row.text === "" ? [] : [row.text]));
  /** The same rows, each as its site and its text. */
  const sited = (snapshot: PageContextSnapshotV1) =>
    snapshot.elements.flatMap((row) =>
      row.text === "" || row.resolution.kind !== "exact"
        ? []
        : [`${siteName(snapshot.occurrences[row.resolution.occurrence]!.siteId)}: ${row.text}`],
    );
  // The catalog's table parts: each renders its tag as the root of its use, `Table` inside a frame.
  // Their children are inserted as nodes, so no parser adds a `tbody`.
  type Part = { children?: JSX.Element; site?: string };
  const Table = (props: Part) => (
    <div data-use={props.site ?? "table"}>
      <table>{props.children}</table>
    </div>
  );
  const TableHeader = (props: Part) => <thead data-use="header">{props.children}</thead>;
  const TableBody = (props: Part) => <tbody data-use="body">{props.children}</tbody>;
  const TableRow = (props: Part) => <tr data-use={props.site ?? "row"}>{props.children}</tr>;
  const TableHead = (props: Part) => <th data-use="head">{props.children}</th>;
  const TableCell = (props: Part) => <td data-use={props.site ?? "cell"}>{props.children}</td>;

  test("a table keeps its rows and its empty cells, each row one line; its other text stays the region's own", () => {
    layout();
    const root = application(() => (
      <section data-use="s5">
        <h2>Plants</h2>
        <table>
          <caption>2 plants</caption>
          <thead>
            <tr>
              <th>Name</th>
              <th>Pot size</th>
              <th>Supplier</th>
              <th />
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <a href="/plants/1">Boston fern</a>
              </td>
              <td>6 inch</td>
              <td />
              <td>
                <input aria-label="Stock" value="8" />
              </td>
            </tr>
            <tr>
              <td>Lavender</td>
              <td>4 inch</td>
              <td>Kew</td>
              <td>
                <input aria-label="Stock" value="0" />
              </td>
            </tr>
            <tr>
              <td>
                <input aria-label="Name" />
              </td>
              <td />
              <td />
              <td />
            </tr>
          </tbody>
        </table>
        <p>Page 1 of 1</p>
      </section>
    ));
    const snapshot = capture(root);
    // The table is one row of the capture, the use's, led by the text before its rows. A line feed
    // starts each table row and a tab each cell; a field's value is no text, and the row that shows
    // no text is no line. The text after the table is a further row of the same use.
    expect(snapshot.elements.map((row) => row.text)).toEqual([
      [
        "Plants 2 plants",
        "Name\tPot size\tSupplier\t",
        "Boston fern\t6 inch\t\t",
        "Lavender\t4 inch\tKew\t",
      ].join("\n"),
      "Page 1 of 1",
    ]);
    expect(new Set(snapshot.elements.map((row) => JSON.stringify(row.resolution))).size).toBe(1);
    expect(snapshot.incomplete).toEqual([]);
  });

  test("a list keeps its items, a listbox its options and a grid built from divs its rows", () => {
    layout();
    const root = application(() => (
      <>
        <nav data-use="s5">
          <ul>
            <li>Home</li>
            <li>
              Plants <span>(2)</span>
            </li>
            <li>
              <img alt="" />
            </li>
          </ul>
        </nav>
        <div data-use="s6" role="listbox">
          <div role="option">Small</div>
          <div role="option">Large</div>
        </div>
        <div data-use="s7" role="grid">
          <div role="rowgroup">
            <div role="row">
              <span role="columnheader">Name</span>
              <span role="columnheader">Stock</span>
            </div>
          </div>
          <div role="row">
            <span role="rowheader">Fern</span>
            <span role="gridcell">8</span>
            trailing
          </div>
        </div>
      </>
    ));
    // Text of a row outside every cell is a cell of its own, where it stands.
    expect(texts(root)).toEqual([
      "\nHome\nPlants (2)",
      "\nSmall\nLarge",
      "\nName\tStock\nFern\t8\ttrailing",
    ]);
  });

  test("a region keeps its first 30 rows and counts the rest; a cell is cut at 60 characters and a line at 200, each marked and counted", () => {
    layout();
    const long =
      "A fern that needs shade, a weekly watering and a pot of its own, never a shared one";
    const root = application(() => (
      <table data-use="s5">
        <tbody>
          <tr>
            <td>{long}</td>
            <td>8</td>
          </tr>
          <tr>
            {Array.from({ length: 9 }, (_, at) => (
              <td>{`${String(at)} ${"x".repeat(28)}`}</td>
            ))}
          </tr>
          {Array.from({ length: 40 }, (_, at) => (
            <tr>
              <td>Plant {at + 1}</td>
            </tr>
          ))}
          <tr>
            <td />
          </tr>
        </tbody>
      </table>
    ));
    const snapshot = capture(root);
    const [, first, second, ...rest] = snapshot.elements[0]!.text.split("\n");
    expect(first).toBe(`${long.slice(0, 59)}…\t8`);
    expect(second).toHaveLength(200);
    expect(second!.split("\t")).toHaveLength(7);
    expect(second!.endsWith(`\t6 ${"x".repeat(11)}\u2026`)).toBe(true);
    // 28 more rows, then an empty line and the count of rows with text past the bound: 42 less 30.
    expect(rest).toEqual([
      ...Array.from({ length: 28 }, (_, at) => `Plant ${String(at + 1)}`),
      "",
      "12",
    ]);
    expect(snapshot.incomplete).toEqual([
      { reason: "rows-bound", count: 12 },
      { reason: "text-bound", count: 2 },
    ]);
  });

  test("authored rows and cells are unchanged, and so is a use whose root is the row", () => {
    layout();
    const root = application(() => (
      <table>
        <tbody>
          <tr>
            <td>Boston fern</td>
            <td>6 inch</td>
          </tr>
          <tr data-use="s5">
            <td>Lavender</td>
            <td>4 inch</td>
          </tr>
          <tr>
            <td data-use="s6">Kew</td>
            <td data-use="s6">2 inch</td>
          </tr>
        </tbody>
      </table>
    ));
    // An authored cell is its own row; a row component is one item with one site, as a list item
    // component is, and its cells its own text.
    expect(texts(root)).toEqual(["Boston fern", "6 inch", "Lavender 4 inch", "Kew", "2 inch"]);
  });

  test("a row's line reads as the page shows the row: what another row of the capture renders under it is in its cell too", () => {
    layout();
    const root = application(() => (
      <table data-use="s5">
        <tbody>
          <tr>
            <td>
              <span data-authored="">Boston fern</span>
            </td>
            <td>6 inch</td>
          </tr>
          <tr>
            <td data-use="s6">Lavender</td>
            <td data-use="s6" />
            <td data-use="s6">4 inch</td>
          </tr>
        </tbody>
      </table>
    ));
    // A cell an authored renderer fills would read empty; a cell another use renders stays a cell.
    // Each of them is still its own row with its own site.
    expect(texts(root)).toEqual([
      "\nBoston fern\t6 inch\nLavender\t\t4 inch",
      "Boston fern",
      "Lavender",
      "4 inch",
    ]);
  });

  test("a spanned cell fills its columns and rows, a row inside a row is its cell's text, and a hidden cell is none", () => {
    layout();
    const root = application(() => (
      <table data-use="s5">
        <tbody>
          <tr>
            <td rowspan="2">Fruit</td>
            <td>Apple</td>
            <td>1</td>
          </tr>
          <tr>
            <td>Banana</td>
            <td>2</td>
          </tr>
          <tr>
            <td colspan="2">Total</td>
            <td>3</td>
          </tr>
          <tr>
            <td colspan="3">No more fruit</td>
          </tr>
          <tr>
            <td>Sizes</td>
            <td>
              <table>
                <tbody>
                  <tr>
                    <td>small</td>
                    <td>large</td>
                  </tr>
                </tbody>
              </table>
              <ul>
                <li>potted</li>
              </ul>
            </td>
            <td>4</td>
          </tr>
          <tr>
            <td hidden>secret</td>
            <td>Shown</td>
          </tr>
          <tr role="presentation">
            <td>Layout</td>
          </tr>
        </tbody>
      </table>
    ));
    // The spanned value is every spanned record's, so each repeats it; a cell over two columns
    // leaves the second empty while a cell follows; a markup role of `presentation` declares no row,
    // so its text stands after the rows.
    expect(texts(root)).toEqual([
      [
        "",
        "Fruit\tApple\t1",
        "Fruit\tBanana\t2",
        "Total\t\t3",
        "No more fruit",
        "Sizes\tsmall large potted\t4",
        "Shown",
      ].join("\n"),
      "Layout",
    ]);
  });

  test("each table or list of one rendering is a row of the capture, led by the text before it", () => {
    layout();
    const root = application(() => (
      <>
        <section data-use="s5">
          <h2>Plants</h2>
          <table>
            <tbody>
              <tr>
                <td>Fern</td>
                <td>5</td>
              </tr>
            </tbody>
          </table>
          <h2>Suppliers</h2>
          <table>
            <tbody>
              <tr>
                <td>Kew</td>
                <td>London</td>
              </tr>
            </tbody>
          </table>
          <ul>
            <li>1</li>
            <li>2</li>
          </ul>
          <button>Next</button>
        </section>
        <div data-use="s6">
          To do
          <ul>
            <li>Order pots</li>
          </ul>
          Doing
          <ul>
            <li>
              <input aria-label="Card" />
            </li>
          </ul>
          <ul>
            <li>Repot ivy</li>
          </ul>
          Done
        </div>
      </>
    ));
    // Two tables and a pager no longer read as one block; text between two lists, whatever holds
    // it, leads the second; a list that shows no text leaves no row.
    expect(sited(capture(root))).toEqual([
      "s5: Plants\nFern\t5",
      "s5: Suppliers\nKew\tLondon",
      "s5: \n1\n2",
      "s5: Next",
      "s6: To do\nOrder pots",
      "s6: Doing\nRepot ivy",
      "s6: Done",
    ]);
  });

  test("a board's columns each read their own cards: a first list past the row bound does not hide the next", () => {
    layout();
    const columns = [
      { title: "To do", cards: Array.from({ length: 40 }, (_, at) => `Order ${String(at + 1)}`) },
      { title: "Doing", cards: ["Repot ivy"] },
      { title: "Done", cards: [] },
    ];
    const root = application(() => (
      <div data-use="s5">
        {columns.map((column) => (
          <section>
            <header>
              <h3>{column.title}</h3>
              <span>{column.cards.length}</span>
            </header>
            {column.cards.length === 0 ? (
              <p>No cards.</p>
            ) : (
              <ul>
                {column.cards.map((card) => (
                  <li>
                    <span data-authored="">{card}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
    ));
    const snapshot = capture(root);
    // The board's rows only: a card's authored title is a row of its own beside them.
    expect(sited(snapshot).filter((row) => row.startsWith("s5: "))).toEqual([
      `s5: To do 40\n${columns[0]!.cards.slice(0, 30).join("\n")}\n\n10`,
      "s5: Doing 1\nRepot ivy",
      "s5: Done 0 No cards.",
    ]);
    expect(snapshot.incomplete).toEqual([{ reason: "rows-bound", count: 10 }]);
  });

  test("a cell hidden by visibility keeps its place in the row; one that takes no box is none", () => {
    layout();
    const root = application(() => (
      <table data-use="s5">
        <tbody>
          <tr>
            <th>Name</th>
            <th>Price</th>
            <th>Cost</th>
            <th>Stock</th>
          </tr>
          <tr>
            <td>Fern</td>
            <td style={{ visibility: "hidden" }}>10.00</td>
            <td>4.00</td>
            <td>5</td>
          </tr>
          <tr>
            <td>Ivy</td>
            <td colspan="2" style={{ visibility: "hidden" }}>
              12.00
            </td>
            <td>7</td>
          </tr>
          <tr>
            <td>Moss</td>
            <td style={{ display: "none" }}>1.00</td>
            <td>0.50</td>
            <td>2</td>
          </tr>
        </tbody>
      </table>
    ));
    // The browser lays a `visibility: hidden` cell out, so the cells after it stay under their
    // headers; a `display: none` cell is not in the row's grid at all.
    expect(texts(root)).toEqual([
      ["", "Name\tPrice\tCost\tStock", "Fern\t\t4.00\t5", "Ivy\t\t\t7", "Moss\t0.50\t2"].join("\n"),
    ]);
  });

  test("a row without cell elements keeps the line bound; a cell element the cell bound", () => {
    layout();
    const body = `${"A fern that needs shade and a weekly watering. ".repeat(3)}Never a shared pot.`;
    expect(body.length).toBeGreaterThan(150);
    const root = application(() => (
      <>
        <ul data-use="s5">
          <li>
            <b>Ada</b> <time>2 h ago</time>
            <p>{body}</p>
          </li>
          <li>{"x".repeat(250)}</li>
          <li>
            {body}
            <span role="cell">Open</span>
          </li>
        </ul>
        <table data-use="s6">
          <tbody>
            <tr>
              <td>{body}</td>
            </tr>
          </tbody>
        </table>
      </>
    ));
    const snapshot = capture(root);
    // A comment (author, time, body) reads whole; a longer item is cut at 200. Text before a cell
    // element is a cell beside it, and a table cell is a cell however many its row has.
    expect(snapshot.elements.map((row) => row.text)).toEqual([
      ["", `Ada 2 h ago ${body}`, `${"x".repeat(199)}…`, `${body.slice(0, 59)}…\tOpen`].join("\n"),
      `\n${body.slice(0, 59)}…`,
    ]);
    expect(snapshot.incomplete).toEqual([{ reason: "text-bound", count: 3 }]);
  });

  test("a table composed of row and cell components reads as one region under the table's site, each part still its own row", () => {
    layout();
    const plants = [
      { name: "Fern", pot: "", stock: "5" },
      { name: "Ivy", pot: "4 inch", stock: "2" },
    ];
    // A component of the project that renders the catalog's row.
    const PlantRow = (props: { plant: (typeof plants)[number] }) => (
      <TableRow>
        <TableCell>{props.plant.name}</TableCell>
        <TableCell>{props.plant.pot}</TableCell>
        <TableCell>{props.plant.stock}</TableCell>
      </TableRow>
    );
    const header = () => (
      <TableRow site="header-row">
        <TableHead>Name</TableHead>
        <TableHead>Pot</TableHead>
        <TableHead>Stock</TableHead>
      </TableRow>
    );
    const rows = () => <For each={plants}>{(plant) => <PlantRow plant={plant} />}</For>;
    const region = "table: \nName\tPot\tStock\nFern\t\t5\nIvy\t4 inch\t2";
    const parts = [
      "head: Name",
      "head: Pot",
      "head: Stock",
      "cell: Fern",
      "cell: 5",
      "cell: Ivy",
      "cell: 4 inch",
      "cell: 2",
    ];
    // With a header and a body component.
    let root = application(() => (
      <Table>
        <TableHeader>{header()}</TableHeader>
        <TableBody>{rows()}</TableBody>
      </Table>
    ));
    expect(sited(capture(root))).toEqual([region, ...parts]);
    // With the rows directly under the table.
    document.body.replaceChildren();
    root = application(() => (
      <Table>
        {header()}
        {rows()}
      </Table>
    ));
    expect(root.querySelector("tr")!.parentElement!.localName).toBe("table");
    expect(sited(capture(root))).toEqual([region, ...parts]);
    // With row groups written in project source between them.
    document.body.replaceChildren();
    root = application(() => (
      <Table>
        <thead data-authored="">{header()}</thead>
        <tbody data-authored="">{rows()}</tbody>
      </Table>
    ));
    expect(sited(capture(root))).toEqual([region, ...parts]);
  });

  test("a package table's lines hold every row in order, whoever rendered it", () => {
    layout();
    // The package renders the header itself; the body holds a row component and an authored row.
    const root = application(() => (
      <div data-use="table">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Stock</th>
            </tr>
          </thead>
          <tbody>
            <TableRow>
              <TableCell>Fern</TableCell>
              <TableCell>5</TableCell>
            </TableRow>
            <tr data-authored="">
              <td>Moss</td>
              <td>1</td>
            </tr>
            <TableRow>
              <TableCell>Ivy</TableCell>
              <TableCell>2</TableCell>
            </TableRow>
          </tbody>
        </table>
      </div>
    ));
    expect(sited(capture(root))).toEqual([
      "table: \nName\tStock\nFern\t5\nMoss\t1\nIvy\t2",
      "cell: Fern",
      "cell: 5",
      "s1: Moss",
      "s1: 1",
      "cell: Ivy",
      "cell: 2",
    ]);
  });

  test("under a row and a row group written in project source, cells are still cells of the package table's line", () => {
    layout();
    const root = application(() => (
      <Table>
        <TableHeader>
          <TableRow site="header-row">
            <TableHead>Name</TableHead>
            <TableHead>Supplier</TableHead>
            <TableHead>Stock</TableHead>
          </TableRow>
        </TableHeader>
        <tbody data-authored="">
          <tr>
            <td>Fern</td>
            <td />
            <td>5</td>
          </tr>
          <tr>
            <TableCell>Ivy</TableCell>
            <TableCell />
            <TableCell>2</TableCell>
          </tr>
        </tbody>
      </Table>
    ));
    // Neither the row nor the row group above such a cell is package output: the open line is
    // what makes it a cell, authored or the root of a use, and the empty one keeps its place.
    expect(sited(capture(root))).toEqual([
      "table: \nName\tSupplier\tStock\nFern\t\t5\nIvy\t\t2",
      "head: Name",
      "head: Supplier",
      "head: Stock",
      "s1: Fern",
      "s1: 5",
      "cell: Ivy",
      "cell: 2",
    ]);
  });

  test("a row group groups rows whatever its role: a presentational one neither splits the table nor is its container", () => {
    layout();
    const root = application(() => (
      <div data-use="table">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Stock</th>
            </tr>
          </thead>
          <tbody role="presentation">
            <tr>
              <td>Fern</td>
              <td>5</td>
            </tr>
          </tbody>
          <tbody data-authored="" role="presentation">
            <tr>
              <td>Ivy</td>
              <td>2</td>
            </tr>
          </tbody>
        </table>
      </div>
    ));
    expect(sited(capture(root))).toEqual([
      "table: \nName\tStock\nFern\t5\nIvy\t2",
      "s1: Ivy",
      "s1: 2",
    ]);
  });

  test("a row hidden by visibility is no line and still takes a row of the cells that span it", () => {
    layout();
    const root = application(() => (
      <table data-use="s5">
        <tbody>
          <tr>
            <td rowspan="3">Fruit</td>
            <td>Apple</td>
          </tr>
          <tr style={{ visibility: "hidden" }}>
            <td>Banana</td>
          </tr>
          <tr>
            <td>Cherry</td>
          </tr>
          <tr>
            <td>Group</td>
            <td>Date</td>
          </tr>
          <tr>
            <td rowspan="2">Nuts</td>
            <td>Almond</td>
          </tr>
          <tr style={{ display: "none" }}>
            <td>Brazil</td>
          </tr>
          <tr>
            <td>Cashew</td>
          </tr>
        </tbody>
      </table>
    ));
    // The browser lays the hidden row out, so the cell over three rows ends with the third; a row
    // that takes no box is not in the grid and uses up none.
    expect(texts(root)).toEqual([
      ["", "Fruit\tApple", "Fruit\tCherry", "Group\tDate", "Nuts\tAlmond", "Nuts\tCashew"].join(
        "\n",
      ),
    ]);
  });

  test("the element that contains a row decides: an authored container gives no line, a package one does", () => {
    layout();
    const root = application(() => (
      <>
        <table>
          <tbody>
            <TableRow>
              <TableCell>Fern</TableCell>
              <TableCell>5</TableCell>
            </TableRow>
          </tbody>
          <TableBody>
            <TableRow>
              <TableCell>Ivy</TableCell>
            </TableRow>
          </TableBody>
        </table>
        <div data-use="card">
          <div data-authored="">
            <li data-use="item">Moss</li>
          </div>
        </div>
        <div data-use="panel">
          <li data-use="item">Sage</li>
          <li data-use="item">Mint</li>
        </div>
      </>
    ));
    // An authored table holding row components reads as it did, and so does a row component
    // under an authored element; one directly under a package element is a line of that element.
    expect(sited(capture(root))).toEqual([
      "cell: Fern",
      "cell: 5",
      "cell: Ivy",
      "item: Moss",
      "panel: \nSage\nMint",
      "item: Sage",
      "item: Mint",
    ]);
  });

  test("a table in a cell is that cell's text and a region of its own: the outer columns do not shift", () => {
    layout();
    const inner = () => (
      <Table site="sizes">
        <TableBody>
          <TableRow>
            <TableCell>small</TableCell>
            <TableCell>large</TableCell>
          </TableRow>
        </TableBody>
      </Table>
    );
    const root = application(() => (
      <>
        <Table>
          <TableBody>
            <TableRow>
              <TableCell>Fern</TableCell>
              <TableCell>{inner()}</TableCell>
              <TableCell>5</TableCell>
            </TableRow>
          </TableBody>
        </Table>
        <div data-use="data-table">
          <table>
            <tbody>
              <tr>
                <td>Ivy</td>
                <td>
                  <div data-authored="">{inner()}</div>
                </td>
                <td>2</td>
              </tr>
            </tbody>
          </table>
        </div>
      </>
    ));
    const rows = sited(capture(root));
    expect(rows.filter((row) => !row.startsWith("cell: "))).toEqual([
      "table: \nFern\tsmall large\t5",
      "sizes: \nsmall\tlarge",
      "data-table: \nIvy\tsmall large\t2",
      "sizes: \nsmall\tlarge",
    ]);
  });

  test("a row component with rows of its own is a line where it stands and holds its rows as lines", () => {
    layout();
    const root = application(() => (
      <ul data-use="tree">
        <li data-use="item">
          Plants
          <ul>
            <li>Ferns</li>
            <li data-use="leaf">Ivy</li>
          </ul>
        </li>
        <li data-use="item">Tools</li>
      </ul>
    ));
    expect(sited(capture(root))).toEqual([
      "tree: \nPlants Ferns Ivy\nTools",
      "item: Plants\nFerns\nIvy",
      "leaf: Ivy",
      "item: Tools",
    ]);
  });

  test("40 composed rows under a header read as the header, 29 rows and a count; a listbox reads its option components", () => {
    layout();
    const root = application(() => (
      <>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {Array.from({ length: 40 }, (_, at) => (
              <TableRow>
                <TableCell>Plant {at + 1}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <ul data-use="listbox" role="listbox">
          <li data-use="option" role="option">
            Small
          </li>
          <li data-authored="" role="option">
            Large
          </li>
        </ul>
      </>
    ));
    const snapshot = capture(root);
    const rows = sited(snapshot);
    expect(rows[0]).toBe(
      `table: \nName\n${Array.from({ length: 29 }, (_, at) => `Plant ${String(at + 1)}`).join("\n")}\n\n11`,
    );
    // The cells of the rows past the bound are still rows of their own.
    expect(rows.filter((row) => row.startsWith("cell: "))).toHaveLength(40);
    expect(rows.slice(-3)).toEqual(["listbox: \nSmall\nLarge", "option: Small", "s1: Large"]);
    expect(snapshot.incomplete).toEqual([{ reason: "rows-bound", count: 11 }]);
  });

  test("what a capture produces decodes: a row of 202 cells, and a cell that spans the rest of its row group", () => {
    layout();
    const root = application(() => (
      <table data-use="s5">
        <tbody>
          <tr>
            {Array.from({ length: 202 }, () => (
              <td>a</td>
            ))}
          </tr>
          <tr>
            {Array.from({ length: 201 }, () => (
              <td />
            ))}
            <td>last</td>
          </tr>
          <tr>
            <td colspan="1000">wide</td>
            <td>after</td>
          </tr>
        </tbody>
        <tbody>
          <tr>
            <td rowspan="0">All</td>
            <td>1</td>
          </tr>
          <tr>
            <td>2</td>
          </tr>
        </tbody>
        <tbody>
          <tr>
            <td>3</td>
          </tr>
        </tbody>
      </table>
    ));
    const snapshot = capture(root);
    const [, cells, empty, wide, ...rest] = snapshot.elements[0]!.text.split("\n");
    expect(cells).toBe(`${"a\t".repeat(99)}a…`);
    expect(empty).toBe(`${"\t".repeat(199)}…`);
    expect(wide).toBe(`wide${"\t".repeat(195)}…`);
    expect(rest).toEqual(["All\t1", "All\t2", "3"]);
    expect(snapshot.incomplete).toEqual([{ reason: "text-bound", count: 3 }]);
  });

  test("a page whose markup declares no row is walked as before: its elements are not asked what they declare", () => {
    layout();
    const read = vi.spyOn(Element.prototype, "getAttribute");
    /** Reads of a `role` attribute while a page of `count` values, and `more`, is captured. */
    const roles = (count: number, more?: () => JSX.Element) => {
      const root = application(() => (
        <section data-use="s5">
          <h2>Plants</h2>
          {Array.from({ length: count }, (_, at) => (
            <span>Plant {at + 1}</span>
          ))}
          {more?.()}
        </section>
      ));
      read.mockClear();
      const text = texts(root);
      document.body.replaceChildren();
      return { text, reads: read.mock.calls.filter(([name]) => name === "role").length };
    };
    // Finding that no row is declared is one query of the start, whatever it holds.
    const flat = roles(2);
    expect(flat.text).toEqual(["Plants Plant 1 Plant 2"]);
    expect(roles(200).reads).toBe(flat.reads);
    const listed = roles(200, () => (
      <ul>
        <li>Home</li>
      </ul>
    ));
    expect(listed.text[0]!.endsWith("\nHome")).toBe(true);
    expect(listed.reads).toBeGreaterThan(200);
  });

  test("outside a line, authored markup inside authored markup is not asked what it declares, and each element is resolved once", () => {
    layout();
    const read = vi.spyOn(Element.prototype, "getAttribute");
    /** Role reads and resolutions while a page of a list, a composed table and `count` authored values is captured. */
    const cost = (count: number) => {
      const root = application(() => (
        <main>
          <nav data-use="s5">
            <ul>
              <li>Home</li>
            </ul>
          </nav>
          <div>
            {Array.from({ length: count }, (_, at) => (
              <p>
                <span>Plant {at + 1}</span>
              </p>
            ))}
          </div>
          <Table>
            <TableBody>
              <TableRow>
                <TableCell>Fern</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </main>
      ));
      const elements = root.querySelectorAll("*").length;
      read.mockClear();
      const rows = sited(capture(root));
      document.body.replaceChildren();
      return {
        rows,
        reads: read.mock.calls.filter(([name]) => name === "role").length,
        resolves,
        elements,
      };
    };
    const few = cost(2);
    expect(few.rows).toEqual([
      "s5: \nHome",
      "s1: Plant 1",
      "s1: Plant 2",
      "table: \nFern",
      "cell: Fern",
    ]);
    const many = cost(200);
    expect(many.reads).toBe(few.reads);
    expect(few.resolves).toBe(few.elements);
    expect(many.resolves).toBe(many.elements);
  });
});

describe("an alert in package output", () => {
  // Sweep17 physio: a catalog form's overlap error came last in the form's one row of text and was
  // cut at 200 characters, so the agent read "This practitioner already has an appointment t".
  test("is a row of its own: a form's error reads whole after the form's long text", () => {
    layout();
    const error = "This practitioner already has an appointment that overlaps this time.";
    const long = `A longer alert: ${"x".repeat(200)} and more`;
    const root = application(() => (
      <form data-use="card">
        <h2>New record</h2>
        <p>Fill in the fields.</p>
        <label>Patient Mira Jovanovic</label>
        <label>Practitioner Lena Brandt</label>
        <label>Date / / Start time Length 30 minutes Status Select... Cancellation reason</label>
        <div role="alert">
          <p>{error}</p>
        </div>
        <div role="alert">{long}</div>
        <button type="submit">Create</button>
      </form>
    ));
    const snapshot = capture(root);
    expect(snapshot.elements.map((row) => row.text)).toEqual([
      "New record Fill in the fields. Patient Mira Jovanovic Practitioner Lena Brandt Date / / " +
        "Start time Length 30 minutes Status Select... Cancellation reason Create",
      error,
      long.slice(0, 200),
    ]);
    // Each alert row names the form's use.
    expect(new Set(snapshot.elements.map((row) => JSON.stringify(row.resolution))).size).toBe(1);
    expect(snapshot.incomplete).toEqual([{ reason: "text-bound", count: 1 }]);
  });
});
