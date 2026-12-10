// @vitest-environment jsdom
/**
 * The record view composites the `RecordDetail` and `RecordList` instances print. Detail: the head
 * with and without a list path, the document title, unfilled slots, slot props read again after
 * they change, the loading state under the composite's own boundary, and the empty state. List:
 * table and cards, the empty and no-match states, selection, pagination, a render prop read again,
 * and new props of equal content keeping the table's nodes and page. Their source imports only
 * public `karst/catalog` exports, Solid and `Title`, so its copy can import them from
 * `karst/catalog`.
 *
 * The document title: `<Title>` registers with `@solidjs/web`'s head registry, which applies the
 * latest registration in a microtask and restores the document's own title, here "Default", when
 * none is left.
 */
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import * as ts from "@typescript/typescript6";
import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, flush } from "solid-js";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";

import { provideApp } from "../src/solid/app-config";
import { RecordDetailView } from "../src/solid/composite/record-detail-view";
import { ConfirmedAction } from "../src/solid/composite/confirmed-action";
import { CreateRecordForm } from "../src/solid/composite/create-record-form";
import { RecordListView } from "../src/solid/composite/record-list-view";
import { recordHref } from "../src/solid/record-routes";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

let restoreDom: (() => void) | undefined;
const mounted: Array<{ dispose(): void }> = [];
const DEFAULT_TITLE = "Default";
beforeAll(() => {
  restoreDom = installCatalogDomShims();
  document.title = DEFAULT_TITLE;
});
afterAll(() => restoreDom?.());
afterEach(() => {
  while (mounted.length) mounted.pop()!.dispose();
  provideApp({});
});
async function settle() {
  flush();
  await tick();
  flush();
}
async function render(fn: () => JSX.Element) {
  const view = mount(fn);
  mounted.push(view);
  flush();
  await tick();
  flush();
  return view.host;
}

const TASK = { id: "t1", title: "Fix login", status: "todo", _label: "Fix login" };
const text = (host: HTMLElement, selector: string) =>
  [...host.querySelectorAll(selector)].map((element) => element.textContent?.trim());

test("with a list path the head is the collection link, a chevron and the title as h1", async () => {
  const host = await render(() => (
    <RecordDetailView
      collection="task"
      id={() => "t1"}
      record={() => TASK}
      listPath={() => "/tasks"}
      fields={[{ key: "status", header: "State" }]}
      colors={[{ key: "status", value: "todo", color: "blue" }]}
      actions={<button type="button">Edit</button>}
      menuActions={<span data-testid="menu-child" />}
      sections={<p data-testid="section">Comments</p>}
    />
  ));
  const link = host.querySelector<HTMLAnchorElement>("a[href='/tasks']")!;
  expect(link.textContent).toBe("Tasks");
  expect(link.nextElementSibling?.tagName.toLowerCase()).toBe("svg");
  expect(text(host, "h1")).toEqual(["Fix login"]);
  expect(host.querySelector("h2")).toBeNull();
  // Actions, then the menu around menuActions; a child that registers no item leaves no trigger.
  const row = host.querySelector("button")!.parentElement!;
  expect(row.className).toBe("flex flex-wrap items-center gap-2");
  expect(row.querySelector("[data-slot=action-menu] [data-testid=menu-child]")).not.toBeNull();
  // fields' headers are the labels; colors reach DetailList.
  expect(text(host, "dt")).toEqual(["State"]);
  expect(host.querySelector("dd [class*=bg-tag-blue]")?.textContent).toBe("todo");
  expect(text(host, "[data-testid=section]")).toEqual(["Comments"]);
});

test("without a list path the title is an h2 alone; unfilled slots add no content and no menu button", async () => {
  const host = await render(() => (
    <RecordDetailView collection="task" id={() => "t1"} record={() => TASK} />
  ));
  expect(host.querySelector("a")).toBeNull();
  expect(host.querySelector("svg")).toBeNull();
  expect(text(host, "h2")).toEqual(["Fix login"]);
  expect(host.querySelector("h1")).toBeNull();
  expect(document.title).toBe(DEFAULT_TITLE);
  // An empty ActionMenu shows no trigger; DetailList lists every field but id and _ keys.
  expect(host.querySelector("button")).toBeNull();
  expect(text(host, "dt")).toEqual(["Title", "Status"]);
});

test("each slot prop is read again after it changes", async () => {
  const [label, setLabel] = createSignal("Edit");
  const [path, setPath] = createSignal<string | undefined>(undefined);
  const [fields, setFields] = createSignal([{ key: "title", header: "Title" }]);
  const [section, setSection] = createSignal("First");
  const [collection, setCollection] = createSignal("task");
  const [id, setId] = createSignal<string | undefined>("t1");
  const host = await render(() => (
    <RecordDetailView
      collection={collection()}
      id={id}
      record={() => (id() === "t2" ? { ...TASK, id: "t2", _label: "Second" } : TASK)}
      listPath={path}
      fields={fields()}
      actions={<button type="button">{label()}</button>}
      menuActions={<span data-testid={`menu-${label()}`} />}
      sections={<p data-testid="section">{section()}</p>}
    />
  ));
  expect(text(host, "button")).toEqual(["Edit"]);
  expect(text(host, "h2")).toEqual(["Fix login"]);
  expect(document.title).toBe(DEFAULT_TITLE);
  setLabel("Rename");
  setPath("/tasks");
  setFields([{ key: "status", header: "Status" }]);
  setSection("Second");
  setCollection("person");
  await settle();
  expect(text(host, "button")).toEqual(["Rename"]);
  expect(host.querySelector("[data-testid=menu-Rename]")).not.toBeNull();
  expect(host.querySelector("a[href='/tasks']")?.textContent).toBe("People");
  expect(text(host, "h1")).toEqual(["Fix login"]);
  expect(text(host, "dt")).toEqual(["Status"]);
  expect(text(host, "[data-testid=section]")).toEqual(["Second"]);
  expect(document.title).toBe("Fix login");
  setId("t2");
  await settle();
  expect(text(host, "h1")).toEqual(["Second"]);
  expect(document.title).toBe("Second");
  setPath(undefined);
  await settle();
  expect(document.title).toBe(DEFAULT_TITLE);
});

test("with a list path the document title is the record's label, else its id, then the app's name", async () => {
  provideApp({ name: "Task Tracker" });
  const [record, setRecord] = createSignal<object>(TASK);
  await render(() => (
    <RecordDetailView collection="task" id={() => "t1"} record={record} listPath={() => "/tasks"} />
  ));
  expect(document.title).toBe("Fix login - Task Tracker");
  setRecord({ id: "t1", title: "Fix login" });
  await settle();
  expect(document.title).toBe("t1 - Task Tracker");
});

test("a boolean record label reads Yes or No in the heading and the document title", async () => {
  provideApp({ name: "Task Tracker" });
  const [record, setRecord] = createSignal<object>({ id: "t1", _label: true });
  const host = await render(() => (
    <RecordDetailView collection="task" id={() => "t1"} record={record} listPath={() => "/tasks"} />
  ));
  expect(text(host, "h1")).toEqual(["Yes"]);
  expect(document.title).toBe("Yes - Task Tracker");
  setRecord({ id: "t1", _label: false });
  await settle();
  expect(text(host, "h1")).toEqual(["No"]);
  expect(document.title).toBe("No - Task Tracker");
});

test("new fields and colors arrays with equal content keep the field list's nodes", async () => {
  const value = () => ({
    fields: [{ key: "status", header: "State" }],
    colors: [{ key: "status", value: "todo", color: "blue" as const }],
  });
  const [fills, setFills] = createSignal(value());
  const host = await render(() => (
    <RecordDetailView
      collection="task"
      id={() => "t1"}
      record={() => TASK}
      fields={fills().fields}
      colors={fills().colors}
    />
  ));
  const list = host.querySelector("dl")!;
  const label = host.querySelector("dt")!;
  const badge = host.querySelector("dd [class*=bg-tag-blue]")!;
  setFills(value());
  flush();
  expect(host.querySelector("dl")).toBe(list);
  expect(host.querySelector("dt")).toBe(label);
  expect(host.querySelector("dd [class*=bg-tag-blue]")).toBe(badge);
  setFills({ ...value(), fields: [{ key: "title", header: "Name" }] });
  flush();
  expect(host.querySelector("dl")).toBe(list);
  expect(text(host, "dt")).toEqual(["Name"]);
});

test("a pending record shows the detail skeleton inside the composite; its siblings stay", async () => {
  let resolve!: (row: typeof TASK) => void;
  const loaded = new Promise<typeof TASK>((done) => (resolve = done));
  const host = await render(() => {
    const record = createMemo(async () => await loaded);
    return (
      <main>
        <p data-testid="sibling">Page</p>
        <RecordDetailView collection="task" id={() => "t1"} record={record} />
      </main>
    );
  });
  expect(host.querySelector("main > [data-slot=loading-state][data-shape=detail]")).not.toBeNull();
  expect(text(host, "[data-testid=sibling]")).toEqual(["Page"]);
  resolve(TASK);
  await waitUntil(() => {
    flush();
    return host.querySelector("h2") !== null;
  });
  expect(host.querySelector("[data-slot=loading-state]")).toBeNull();
  expect(text(host, "h2")).toEqual(["Fix login"]);
});

/** A read that got no answer, as Karst's client runtime throws it: coded, with no message for the person. */
const lost = () =>
  Object.assign(
    new Error("KST_SERVER_OPERATION_OUTCOME_UNKNOWN: server-operation transport failed"),
    {
      code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
      fault: "system",
    },
  );
const tryAgain = (host: HTMLElement) =>
  host.querySelector<HTMLButtonElement>("[data-slot=error-state] button")!;

test("a failed record read shows ErrorState inside the composite; its siblings stay; Try again shows the record", async () => {
  let reads = 0;
  const host = await render(() => {
    const record = createMemo(async () => {
      reads += 1;
      if (reads === 1) throw lost();
      return TASK;
    });
    return (
      <main>
        <p data-testid="sibling">Page</p>
        <RecordDetailView collection="task" id={() => "t1"} record={record} />
      </main>
    );
  });
  await waitUntil(() => {
    flush();
    return host.querySelector("[data-slot=error-state]") !== null;
  });
  expect(host.querySelector("main > [data-slot=error-state]")?.textContent).toBe(
    "Something went wrong.Could not reach the server.Try again",
  );
  expect(text(host, "[data-testid=sibling]")).toEqual(["Page"]);
  tryAgain(host).click();
  await waitUntil(() => {
    flush();
    return host.querySelector("h2") !== null;
  });
  expect(host.querySelector("[data-slot=error-state]")).toBeNull();
  expect(text(host, "h2")).toEqual(["Fix login"]);
  expect(reads).toBe(2);
});

test("no document title while the record reads; the label once it answers", async () => {
  let resolve!: (row: typeof TASK) => void;
  const loaded = new Promise<typeof TASK>((done) => (resolve = done));
  const host = await render(() => {
    const record = createMemo(async () => await loaded);
    return (
      <RecordDetailView
        collection="task"
        id={() => "t1"}
        record={record}
        listPath={() => "/tasks"}
      />
    );
  });
  expect(host.querySelector("[data-slot=loading-state]")).not.toBeNull();
  expect(document.title).toBe(DEFAULT_TITLE);
  resolve(TASK);
  await waitUntil(() => {
    flush();
    return document.title === "Fix login";
  });
  expect(text(host, "h1")).toEqual(["Fix login"]);
});

test("no id or a missing record shows the empty state and no head or sections", async () => {
  for (const [id, record] of [
    [undefined, undefined],
    ["t1", null],
    ["t9", TASK],
  ] as const) {
    const host = await render(() => (
      <RecordDetailView
        collection="task"
        id={() => id}
        record={() => record}
        listPath={() => "/tasks"}
        actions={<button type="button">Edit</button>}
        sections={<p data-testid="section" />}
      />
    ));
    expect(host.querySelector("h1, h2, button, [data-testid=section]")).toBeNull();
    expect(host.textContent).toContain(id === "t9" ? "Fix login" : "No record selected.");
    mounted.pop()!.dispose();
  }
});

const settleUntil = (until: () => boolean) =>
  waitUntil(() => {
    flush();
    return until();
  });
const TASKS = [
  { id: "t1", title: "Fix login", status: "todo", _labels: {}, _rollups: { notes: 2 } },
  { id: "t2", title: "Write docs", status: "done", _labels: {}, _rollups: { notes: 0 } },
  { id: "t3", title: "Ship it", status: "todo", _labels: {}, _rollups: { notes: 1 } },
];
const cellText = (host: HTMLElement) =>
  [...host.querySelectorAll("tbody tr")].map((row) =>
    [...row.querySelectorAll("td")].map((cell) => cell.textContent?.trim()).join("|"),
  );
const pageText = (host: HTMLElement) =>
  host.querySelector("[data-slot=data-table-page]")?.textContent?.trim();

const NOTES = {
  key: "notes",
  header: "Notes",
  relatedCollection: "notes",
  parentField: "taskId",
  aggregate: "count",
};

test("a table: title links, a count column, a named row menu holding rowActions, and toolbar actions", async () => {
  const host = await render(() => (
    <RecordListView
      page={() => ({ rows: TASKS })}
      presentation="table"
      titleKey="title"
      columns={[{ key: "title", header: "Title" }]}
      aggregateColumns={[NOTES]}
      sortKey="title"
      colors={[{ key: "status", value: "todo", color: "blue" }]}
      titleHref={(row) => `/tasks/${row.id}`}
      rowActions={(rowId, row) => <span data-testid={`action-${rowId}`} data-title={row.title} />}
      rowButtons={(rowId, row) => <span data-testid={`button-${rowId}`} data-title={row.title} />}
      toolbarActions={<button type="button">Export</button>}
    />
  ));
  await settleUntil(() => host.querySelectorAll("tbody tr").length === 3);
  expect(text(host, "th")).toEqual(["Title", "Notes", ""]);
  expect(cellText(host)).toEqual(["Fix login|2|", "Ship it|1|", "Write docs|0|"]);
  expect(host.querySelector<HTMLAnchorElement>("tbody a")?.getAttribute("href")).toBe("/tasks/t1");
  const menu = host.querySelector("tbody tr [data-slot=action-menu]")!;
  // Each row's actions and buttons get its record, which a slug page's link reads.
  expect(menu.querySelector("[data-testid=action-t1]")?.getAttribute("data-title")).toBe(
    "Fix login",
  );
  expect(host.querySelector("tbody tr [data-testid=button-t1]")?.getAttribute("data-title")).toBe(
    "Fix login",
  );
  expect(text(host, "[data-slot=data-table-toolbar] button")).toEqual(["Export"]);
  // No bulk actions: no checkboxes.
  expect(host.querySelector("input[type=checkbox]")).toBeNull();
});

test("a read-only grouped table, as a CRUD's readOnly part prints it: a heading row per group in the field's order, plain titles and no row menu", async () => {
  const MENU = [
    { id: "m1", name: "Oat flat white", category: "coffee", price: 3.8, _labels: {} },
    { id: "m2", name: "Banana bread", category: "pastries", price: 3.4, _labels: {} },
    { id: "m3", name: "Earl grey", category: "tea", price: 2.6, _labels: {} },
    { id: "m4", name: "Americano", category: "coffee", price: 3.2, _labels: {} },
  ];
  const host = await render(() => (
    <RecordListView
      page={() => ({ rows: MENU })}
      presentation="table"
      titleKey="name"
      columns={[
        { key: "name", header: "Name" },
        { key: "price", header: "Price" },
      ]}
      sortDescending={false}
      bulkActions={() => <></>}
      rowActions={() => <></>}
      groupKey="category"
      groupOrder={["coffee", "tea", "pastries", "lunch"]}
      titleLinks={false}
      titleHref={(row) => `/menu-item/${row.id}`}
      toolbarActions={<></>}
      pageSize={100}
    />
  ));
  await settleUntil(() => host.querySelectorAll("tbody tr:not([data-group])").length === 4);
  expect(text(host, "tbody tr[data-group]")).toEqual(["coffee (2)", "tea (1)", "pastries (1)"]);
  expect(cellText(host).filter((row) => !row.includes("("))).toEqual([
    "Americano|3.2|",
    "Oat flat white|3.8|",
    "Earl grey|2.6|",
    "Banana bread|3.4|",
  ]);
  expect(host.querySelector("tbody a")).toBeNull();
  expect(host.querySelector("tbody button")).toBeNull();
  expect(host.querySelector("input[type=checkbox]")).toBeNull();
  expect(host.querySelector("[data-slot=data-table-page]")).toBeNull();
});

// A CRUD readOnly page with a row create action (class booking): each row's Book stays a button
// beside a menu that has no items, and a full row's reads Full, disabled.
test("a row action form that stays a button shows at each row's end, disabled where it is unavailable", async () => {
  const CLASSES = [
    { id: "c1", name: "Sunrise Flow", capacity: 12, _labels: {} },
    { id: "c2", name: "Evening Yin", capacity: 1, _labels: {} },
  ];
  const host = await render(() => (
    <RecordListView
      page={() => ({ rows: CLASSES })}
      presentation="table"
      titleKey="name"
      columns={[{ key: "name", header: "Name" }]}
      titleLinks={false}
      rowActions={(rowId) => (
        <CreateRecordForm
          dialog
          menuItem={false}
          label="Book"
          unavailable={rowId === "c2" ? "Full" : undefined}
          fields={[{ name: "name", label: "Name", input: "text", required: true }]}
          run={async () => undefined}
        />
      )}
    />
  ));
  await settleUntil(() => host.querySelectorAll("tbody tr").length === 2);
  const rows = [...host.querySelectorAll("tbody tr")];
  const buttonsOf = (row: Element) =>
    [...row.querySelectorAll("button")].map((element) => [
      element.textContent?.trim(),
      element.disabled,
    ]);
  // Sorted by name: Evening Yin first.
  expect(rows.map(buttonsOf)).toEqual([[["Full", true]], [["Book", false]]]);
  // No item registered with the row's menu, so it shows no trigger.
  expect(host.querySelector("button[aria-label^='Actions for']")).toBeNull();
});

// The plant-watering trials (2026-11-27): a ConfirmedAction in rowActions is a "⋯" item; in
// rowButtons it is a button on every row, before the menu, and a press runs it.
test.each(["table", "cards"] as const)(
  "%s: rowButtons are buttons on each row before its menu; the same action in rowActions is only a menu item",
  async (presentation) => {
    const ran: string[] = [];
    const action = (rowId: string) => (
      <ConfirmedAction
        label="Contacted today"
        confirmation="Set lastContacted to today"
        confirm={false}
        run={async () => void ran.push(rowId)}
      />
    );
    const host = await render(() => (
      <RecordListView
        page={() => ({ rows: TASKS })}
        presentation={presentation}
        titleKey="title"
        titleLinks={false}
        rowButtons={action}
        rowActions={(rowId) => (
          <ConfirmedAction label="Archive" confirmation="Archive it?" run={async () => rowId} />
        )}
      />
    ));
    await settleUntil(() => host.querySelectorAll("[data-slot=action-menu]").length === 3);
    const buttons = [...host.querySelectorAll("button")].map((node) => node.textContent?.trim());
    expect(buttons.filter((label) => label === "Contacted today")).toHaveLength(3);
    // Archive registered with each row's menu: no button of its own, one trigger per row.
    expect(buttons).not.toContain("Archive");
    expect(host.querySelectorAll("button[aria-label^='Actions for']")).toHaveLength(3);
    const first = [...host.querySelectorAll("button")].find(
      (node) => node.textContent?.trim() === "Contacted today",
    )!;
    const trigger = host.querySelector("button[aria-label='Actions for Fix login']")!;
    // Before the menu in document order.
    expect(first.compareDocumentPosition(trigger) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    first.click();
    await settleUntil(() => ran.length === 1);
    expect(ran).toEqual(["t1"]);
  },
);

// The CRUD parity fixtures record a row's menu as the cell's own child: a list whose rowButtons
// render nothing (an unfilled hole) or that has none adds no wrapper around it.
test.each([
  ["table", "rowButtons render nothing", () => []],
  ["cards", "rowButtons render nothing", () => []],
  ["table", "no rowButtons", undefined],
  ["cards", "no rowButtons", undefined],
] as const)(
  "%s, %s: the row's menu sits alone in its cell",
  async (presentation, _, rowButtons) => {
    const host = await render(() => (
      <RecordListView
        page={() => ({ rows: TASKS })}
        presentation={presentation}
        titleKey="title"
        titleLinks={false}
        rowButtons={rowButtons}
        rowActions={(rowId) => (
          <ConfirmedAction label="Archive" confirmation="Archive it?" run={async () => rowId} />
        )}
      />
    ));
    await settleUntil(() => host.querySelectorAll("[data-slot=action-menu]").length === 3);
    const parents = [...host.querySelectorAll("[data-slot=action-menu]")].map(
      (menu) => menu.parentElement!.tagName,
    );
    expect(parents).toEqual(Array(3).fill(presentation === "table" ? "TD" : "DIV"));
  },
);

test("badges: a label beside the title for each true boolean, in the table and on cards, and none for false or empty", async () => {
  const MENU = [
    { id: "m1", name: "Oat flat white", vegan: true, seasonal: true, _labels: {} },
    { id: "m2", name: "Banana bread", vegan: false, seasonal: true, _labels: {} },
    { id: "m3", name: "Earl grey", vegan: null, seasonal: false, _labels: {} },
  ];
  const badges = [
    { field: "vegan", label: "Plant-based" },
    { field: "seasonal", label: "Seasonal" },
  ];
  const labels = (host: HTMLElement, row: string) =>
    text(host.querySelector<HTMLElement>(row)!, "[data-slot=record-badge]");
  const table = await render(() => (
    <RecordListView
      page={() => ({ rows: MENU })}
      presentation="table"
      titleKey="name"
      columns={[{ key: "name", header: "Name" }]}
      titleHref={(row) => `/menu/${row.id}`}
      badges={badges}
    />
  ));
  await settleUntil(() => table.querySelectorAll("tbody tr").length === 3);
  // Sorted by name: Banana bread, Earl grey, Oat flat white.
  expect(cellText(table)).toEqual([
    "Banana breadSeasonal|",
    "Earl grey|",
    "Oat flat whitePlant-basedSeasonal|",
  ]);
  expect(labels(table, "tbody tr:nth-child(3)")).toEqual(["Plant-based", "Seasonal"]);
  // Beside the title link, not inside it.
  expect(table.querySelector("tbody a [data-slot=record-badge]")).toBeNull();
  const cards = await render(() => (
    <RecordListView
      page={() => ({ rows: MENU })}
      presentation="cards"
      titleKey="name"
      titleHref={(row) => `/menu/${row.id}`}
      badges={badges}
    />
  ));
  await settleUntil(() => cards.querySelectorAll("[data-row-id]").length === 3);
  expect(labels(cards, "[data-row-id=m1]")).toEqual(["Plant-based", "Seasonal"]);
  expect(labels(cards, "[data-row-id=m2]")).toEqual(["Seasonal"]);
  expect(labels(cards, "[data-row-id=m3]")).toEqual([]);
  expect(cards.querySelector("[data-row-id] a [data-slot=record-badge]")).toBeNull();
});

test("aggregate columns follow the columns and show each row's rollup, 0 included", async () => {
  const totals: Readonly<Record<string, Readonly<Record<string, number | null>>>> = {
    t1: { paid: 240, lastPaid: 120 },
    t2: { paid: 0, lastPaid: null },
    t3: { paid: 85.5, lastPaid: 85.5 },
  };
  const host = await render(() => (
    <RecordListView
      page={() => ({
        rows: TASKS.map((row) => ({ ...row, _rollups: { ...row._rollups, ...totals[row.id] } })),
      })}
      presentation="table"
      titleKey="title"
      columns={[{ key: "title", header: "Title" }]}
      aggregateColumns={[
        NOTES,
        {
          key: "paid",
          header: "Paid to date",
          relatedCollection: "orders",
          parentField: "taskId",
          aggregate: "sum",
          valueField: "total",
          where: { status: { equals: "paid" } },
        },
        {
          key: "lastPaid",
          header: "Largest",
          relatedCollection: "orders",
          parentField: "taskId",
          aggregate: "max",
          valueField: "total",
        },
      ]}
      sortKey="title"
    />
  ));
  await settleUntil(() => host.querySelectorAll("tbody tr").length === 3);
  expect(text(host, "th")).toEqual(["Title", "Notes", "Paid to date", "Largest", ""]);
  expect(cellText(host)).toEqual([
    "Fix login|2|240|120|",
    "Ship it|1|85.5|85.5|",
    "Write docs|0|0||",
  ]);
});

// The tool-library trials of 2026-11-27: a tool with no open loan reads Available.
test("an aggregate column or field with emptyText shows it while the measure has no value; a 0 count stays 0", async () => {
  const due = {
    key: "dueBack",
    header: "Due back",
    relatedCollection: "loans",
    parentField: "toolId",
    aggregate: "latest",
    valueField: "dueDate",
    orderField: "dueDate",
    emptyText: "Available",
  };
  const loans = { ...NOTES, emptyText: "None" };
  const rollups: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
    t1: { dueBack: "2026-12-05" },
    t2: { dueBack: null },
    t3: {},
  };
  const host = await render(() => (
    <RecordListView
      page={() => ({
        rows: TASKS.map((row) => ({ ...row, _rollups: { ...row._rollups, ...rollups[row.id] } })),
      })}
      presentation="table"
      titleKey="title"
      columns={[{ key: "title", header: "Title" }]}
      aggregateColumns={[loans, due]}
      sortKey="title"
    />
  ));
  await settleUntil(() => host.querySelectorAll("tbody tr").length === 3);
  expect(cellText(host)).toEqual([
    "Fix login|2|2026-12-05|",
    "Ship it|1|Available|",
    "Write docs|0|Available|",
  ]);
  const detail = await render(() => (
    <RecordDetailView
      collection="tools"
      id={() => "t2"}
      record={() => ({ id: "t2", title: "Ladder", _label: "Ladder", _rollups: { dueBack: null } })}
      fields={[{ key: "title", header: "Tool" }]}
      aggregateFields={[due]}
    />
  ));
  expect(text(detail, "dd")).toEqual(["Ladder", "Available"]);
  mounted.pop()!.dispose();
  mounted.pop()!.dispose();
  // The row keeps its empty value, so a sort by the column orders the empty rows first and the
  // numbers by size, as without emptyText; a card shows the line with emptyText too.
  const largest = {
    key: "largest",
    header: "Largest",
    relatedCollection: "orders",
    parentField: "taskId",
    aggregate: "max",
    valueField: "total",
    emptyText: "None",
  };
  const totals: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
    t1: { largest: 120 },
    t2: { largest: null },
    t3: { largest: 85.5 },
  };
  const totalled = () => ({
    rows: TASKS.map((row) => ({ ...row, _rollups: { ...row._rollups, ...totals[row.id] } })),
  });
  const sorted = await render(() => (
    <RecordListView
      page={totalled}
      presentation="table"
      titleKey="title"
      columns={[{ key: "title", header: "Title" }]}
      aggregateColumns={[largest]}
      sortKey="largest"
    />
  ));
  await settleUntil(() => sorted.querySelectorAll("tbody tr").length === 3);
  expect(cellText(sorted)).toEqual(["Write docs|None|", "Ship it|85.5|", "Fix login|120|"]);
  mounted.pop()!.dispose();
  const cards = await render(() => (
    <RecordListView
      page={totalled}
      presentation="cards"
      titleKey="title"
      columns={[{ key: "title", header: "Title" }]}
      aggregateColumns={[largest]}
      sortKey="title"
    />
  ));
  await settleUntil(() => cards.querySelectorAll("[data-row-id]").length === 3);
  expect(text(cards.querySelector("[data-row-id=t2]")!, "dd")).toEqual(["None"]);
});

const SPOTS_LEFT = {
  key: "spotsLeft",
  header: "Spots left",
  relatedCollection: "bookings",
  parentField: "classId",
  aggregate: "remaining",
  totalField: "capacity",
};
// Yoga has 3 bookings, Pilates none, and Spin no capacity.
const CLASSES = [
  { id: "c1", name: "Yoga", capacity: 12, _labels: {}, _rollups: { spotsLeft: 3 } },
  { id: "c2", name: "Pilates", capacity: 8, _labels: {}, _rollups: { spotsLeft: 0 } },
  { id: "c3", name: "Spin", capacity: null, _labels: {}, _rollups: { spotsLeft: 2 } },
];

test("a remaining column shows its totalField less the rollup; no total shows empty", async () => {
  const host = await render(() => (
    <RecordListView
      page={() => ({ rows: CLASSES })}
      presentation="table"
      titleKey="name"
      columns={[
        { key: "name", header: "Class" },
        { key: "capacity", header: "Capacity" },
      ]}
      aggregateColumns={[SPOTS_LEFT]}
      sortKey="name"
    />
  ));
  await settleUntil(() => host.querySelectorAll("tbody tr").length === 3);
  expect(text(host, "th")).toEqual(["Class", "Capacity", "Spots left", ""]);
  expect(cellText(host)).toEqual(["Pilates|8|8|", "Spin|||", "Yoga|12|9|"]);
});

test("aggregateFields follow the fields, or the default fields, with their headers", async () => {
  const yoga = { ...CLASSES[0]!, _label: "Yoga" };
  const listed = await render(() => (
    <RecordDetailView
      collection="classes"
      id={() => "c1"}
      record={() => yoga}
      fields={[{ key: "capacity", header: "Capacity" }]}
      aggregateFields={[SPOTS_LEFT]}
    />
  ));
  expect(text(listed, "dt")).toEqual(["Capacity", "Spots left"]);
  expect(text(listed, "dd")).toEqual(["12", "9"]);
  mounted.pop()!.dispose();
  const defaulted = await render(() => (
    <RecordDetailView
      collection="classes"
      id={() => "c2"}
      record={() => ({ ...CLASSES[1]!, _label: "Pilates" })}
      aggregateFields={[SPOTS_LEFT]}
    />
  ));
  expect(text(defaulted, "dt")).toEqual(["Name", "Capacity", "Spots left"]);
  expect(text(defaulted, "dd")).toEqual(["Pilates", "8", "8"]);
  mounted.pop()!.dispose();
  // No capacity, or a record read without rollups, shows the field empty.
  for (const record of [CLASSES[2]!, { id: "c1", name: "Yoga", capacity: 12 }]) {
    const empty = await render(() => (
      <RecordDetailView
        collection="classes"
        id={() => record.id}
        record={() => record}
        fields={[{ key: "name", header: "Class" }]}
        aggregateFields={[SPOTS_LEFT]}
      />
    ));
    expect(text(empty, "dt")).toEqual(["Class", "Spots left"]);
    expect(text(empty, "dd")[1], record.id).toBe("");
    mounted.pop()!.dispose();
  }
});

test("a remaining column follows a change of the columns over the same page", async () => {
  const page = { rows: CLASSES };
  const [columns, setColumns] = createSignal<readonly (typeof SPOTS_LEFT)[]>([
    { ...SPOTS_LEFT, aggregate: "count" },
  ]);
  const host = await render(() => (
    <RecordListView
      page={() => page}
      presentation="table"
      titleKey="name"
      columns={[{ key: "name", header: "Class" }]}
      aggregateColumns={columns()}
      sortKey="name"
    />
  ));
  await settleUntil(() => host.querySelectorAll("tbody tr").length === 3);
  expect(cellText(host)).toEqual(["Pilates|0|", "Spin|2|", "Yoga|3|"]);
  setColumns([SPOTS_LEFT]);
  await settleUntil(() => cellText(host)[0] === "Pilates|8|");
  expect(cellText(host)).toEqual(["Pilates|8|", "Spin||", "Yoga|9|"]);
});

test("a table whose collection has no record page shows its titles as plain text", async () => {
  // As a list prints it: no route declares a record page for tasks, so recordHref is undefined.
  const host = await render(() => (
    <RecordListView
      page={() => ({ rows: TASKS })}
      presentation="table"
      titleKey="title"
      columns={[{ key: "title", header: "Title" }]}
      titleHref={(row) => recordHref("tasks", row, "/tasks")}
    />
  ));
  await settleUntil(() => host.querySelectorAll("tbody tr").length === 3);
  expect(cellText(host)).toEqual(["Fix login|", "Ship it|", "Write docs|"]);
  expect(host.querySelector("tbody a")).toBeNull();
});

test("cards: the description, plain titles with titleLinks false, and a toolbar row above them", async () => {
  const host = await render(() => (
    <RecordListView
      page={() => ({ rows: TASKS })}
      presentation="cards"
      titleKey="title"
      descriptionKey="status"
      titleLinks={false}
      titleHref={(row) => `/tasks/${row.id}`}
      filterFields={[{ name: "status", label: "Status", kind: "enum", options: ["todo", "done"] }]}
      toolbarActions={<button type="button">Export</button>}
    />
  ));
  await settleUntil(() => host.querySelectorAll("[data-row-id]").length === 3);
  expect(host.querySelector("table")).toBeNull();
  expect(host.querySelector("[data-row-id] a")).toBeNull();
  // Sorted by the title: Fix login, Ship it, Write docs.
  expect(text(host, "[data-row-id] p")).toEqual(["todo", "todo", "done"]);
  const toolbar = host.querySelector("section > div")!;
  expect(toolbar.querySelector("[data-filter-field=status]")).not.toBeNull();
  expect(text(toolbar as HTMLElement, "button").at(-1)).toBe("Export");
});

// The tool-library brief's follow-up (luna, 2026-11-27): each tool shows its latest loan's due date.
test("cards: a latest column shows the linked record's date or text as a line, and a row without one shows no line", async () => {
  const due = new Date("2026-12-05T00:00:00.000Z");
  const tools = [
    { name: "Cordless drill", _rollups: { until: due, by: "Sam Okafor" } },
    { name: "Hedge trimmer", _rollups: { until: null, by: null } },
    { name: "Ladder", _rollups: { until: null, by: null } },
  ].map((row, index) => ({ id: `t${index + 1}`, description: null, _labels: {}, ...row }));
  const latest = (key: string, header: string, valueField: string) => ({
    key,
    header,
    relatedCollection: "loans",
    parentField: "toolId",
    aggregate: "latest",
    valueField,
    orderField: "dueDate",
  });
  const host = await render(() => (
    <RecordListView
      page={() => ({ rows: tools })}
      presentation="cards"
      titleKey="name"
      descriptionKey="description"
      columns={[
        { key: "name", header: "Name" },
        { key: "description", header: "Description" },
      ]}
      aggregateColumns={[
        latest("until", "On loan until", "dueDate"),
        latest("by", "Borrowed by", "borrower"),
      ]}
    />
  ));
  await settleUntil(() => host.querySelectorAll("[data-row-id]").length === 3);
  const lines = (id: string) =>
    [...host.querySelectorAll(`[data-row-id=${id}] dl > div`)].map((line) => [
      line.querySelector("dt")?.textContent,
      line.querySelector("dd")?.textContent,
    ]);
  expect(lines("t1")).toEqual([
    ["On loan until", "Dec 5, 2026"],
    ["Borrowed by", "Sam Okafor"],
  ]);
  expect(lines("t2")).toEqual([]);
  expect(lines("t3")).toEqual([]);
});

test("cards: each column but the title, the detail, the group field and a badge's field is a labelled line under the title, aggregate columns last; groups and row actions keep their place (the cafe-menu and class-booking trials, 2026-11-26)", async () => {
  const MENU = [
    {
      id: "m1",
      name: "Oat flat white",
      category: "coffee",
      price: 3.8,
      vegan: true,
      note: "Oat milk",
      capacity: 5,
      _labels: {},
      _rollups: { left: 2 },
    },
    {
      id: "m2",
      name: "Earl grey",
      category: "tea",
      price: 2.6,
      vegan: false,
      note: "Loose leaf",
      capacity: null,
      _labels: {},
      _rollups: { left: 0 },
    },
  ];
  const host = await render(() => (
    <RecordListView
      page={() => ({ rows: MENU })}
      presentation="cards"
      titleKey="name"
      descriptionKey="note"
      titleLinks={false}
      columns={[
        { key: "name", header: "Name" },
        { key: "category", header: "Category" },
        { key: "price", header: "Price" },
        { key: "vegan", header: "Vegan" },
        { key: "note", header: "Note" },
      ]}
      aggregateColumns={[
        {
          key: "left",
          header: "Spots left",
          relatedCollection: "bookings",
          parentField: "itemId",
          aggregate: "remaining",
          totalField: "capacity",
        },
      ]}
      groupKey="category"
      groupOrder={["coffee", "tea"]}
      badges={[{ field: "vegan", label: "Plant-based" }]}
      rowActions={() => <button type="button">Book</button>}
    />
  ));
  await settleUntil(() => host.querySelectorAll("[data-row-id]").length === 2);
  const lines = (id: string) =>
    [...host.querySelectorAll(`[data-row-id=${id}] dl > div`)].map((line) => [
      line.querySelector("dt")?.textContent,
      line.querySelector("dd")?.textContent,
    ]);
  expect(lines("m1")).toEqual([
    ["Price", "3.8"],
    ["Spots left", "3"],
  ]);
  // A row without a total has nothing left to show, so no line.
  expect(lines("m2")).toEqual([["Price", "2.6"]]);
  expect(text(host, "[data-row-id] p")).toEqual(["Oat milk", "Loose leaf"]);
  expect(text(host, "[data-row-id=m1] [data-slot=record-badge]")).toEqual(["Plant-based"]);
  expect(text(host, "section[data-group] h2")).toEqual(["coffee (1)", "tea (1)"]);
  // A row button stays on its card.
  expect(text(host, "[data-row-id=m2] button")).toEqual(["Book"]);
  // Without columns, a card shows only its title and detail, as before.
  const plain = await render(() => (
    <RecordListView
      page={() => ({ rows: MENU })}
      presentation="cards"
      titleKey="name"
      descriptionKey="note"
    />
  ));
  await settleUntil(() => plain.querySelectorAll("[data-row-id]").length === 2);
  expect(plain.querySelector("dl")).toBeNull();
  // A date group heads only the day, so its field keeps its line, such as a class's time.
  const starts = new Date(2026, 10, 30, 7, 0);
  const timetable = await render(() => (
    <RecordListView
      page={() => ({ rows: [{ id: "c1", name: "Sunrise Flow", startsAt: starts, _labels: {} }] })}
      presentation="cards"
      titleKey="name"
      columns={[
        { key: "name", header: "Name" },
        { key: "startsAt", header: "Starts" },
      ]}
      groupKey="startsAt"
    />
  ));
  await settleUntil(() => timetable.querySelectorAll("[data-row-id]").length === 1);
  expect(text(timetable, "[data-row-id] dt")).toEqual(["Starts"]);
});

test("presets alone render the filter bar; a pressed one loads with its conditions", async () => {
  const emitted: Readonly<Record<string, unknown>>[] = [];
  const host = await render(() => (
    <RecordListView
      page={(filters) => {
        emitted.push(filters);
        return { rows: TASKS };
      }}
      presentation="table"
      titleKey="title"
      filterPresets={[
        { label: "Open", conditions: [{ status: { in: ["todo"] } }] },
        // A relationship tests only whether it is empty: its operands would be record ids.
        { label: "Unassigned only", conditions: [{ ownerId: { exists: false } }] },
      ]}
    />
  ));
  await settleUntil(() => host.querySelectorAll("tbody tr").length === 3);
  const preset = (label: string) =>
    [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === label,
    )!;
  expect(preset("Open").getAttribute("data-filter-field")).toBe("preset:0");
  expect(emitted).toEqual([{}]);
  preset("Open").click();
  await settleUntil(() => emitted.length === 2);
  expect(emitted[1]).toEqual({ and: [{ status: { in: ["todo"] } }] });
  preset("Unassigned only").click();
  await settleUntil(() => emitted.length === 3);
  expect(emitted[2]).toEqual({
    and: [{ status: { in: ["todo"] } }, { ownerId: { exists: false } }],
  });
});

test("no rows: the empty text, the New hint with the create button's label, a fixed filter, search text, and picked filters with Clear filters", async () => {
  const cases = [
    [{}, "No records yet.Records you add show here."],
    [{ emptyText: "Nothing planned.", newHint: true }, "Nothing planned.Use New to add one."],
    [{ newHint: true, createLabel: "Add customer" }, "No records yet.Use Add customer to add one."],
    [{ createLabel: "Add customer" }, "No records yet.Records you add show here."],
    [{ where: { status: { equals: "done" } } }, "No matches.No record matches this list's filter."],
    [{ query: () => "login", emptyText: "Nothing planned." }, "Nothing planned."],
  ] as const;
  for (const [props, shown] of cases) {
    const host = await render(() => (
      <RecordListView
        page={() => ({ rows: [] })}
        presentation="table"
        titleKey="title"
        {...props}
      />
    ));
    await settleUntil(() => host.querySelector("tbody [data-slot=empty-state]") !== null);
    expect(host.querySelector("tbody")!.textContent).toBe(shown);
    mounted.pop()!.dispose();
  }
  const emitted: Readonly<Record<string, unknown>>[] = [];
  const host = await render(() => (
    <RecordListView
      page={(filters) => {
        emitted.push(filters);
        return { rows: Object.keys(filters).length === 0 ? TASKS : [] };
      }}
      presentation="table"
      titleKey="title"
      filterFields={[{ name: "status", label: "Status", kind: "enum", options: ["todo", "done"] }]}
    />
  ));
  await settleUntil(() => host.querySelectorAll("tbody tr").length === 3);
  [...host.querySelectorAll<HTMLButtonElement>("[data-filter-field=status] button")]
    .find((button) => button.textContent === "done")!
    .click();
  await settleUntil(() => host.textContent!.includes("No record matches the filters."));
  expect(emitted).toEqual([{}, { and: [{ status: { in: ["done"] } }] }]);
  const bar = host.querySelector("[data-filter-field=status]");
  [...host.querySelectorAll<HTMLButtonElement>("tbody button")]
    .find((button) => button.textContent === "Clear filters")!
    .click();
  await settleUntil(() => emitted.length === 3);
  expect(emitted[2]).toEqual({});
  // The bar is made again, with nothing picked.
  await settleUntil(() => host.querySelector("[data-filter-field=status]") !== bar);
  expect(host.querySelector("[data-filter-field=status] [data-pressed]")).toBeNull();
});

/**
 * A URL query the way the Router's `useSearchParams` hands it over: a reactive object, and a
 * setter merging keys into it (null removes one) that records each write.
 */
function fakeUrl(initial: Record<string, string | string[]> = {}) {
  const [query, setQuery] = createSignal<Record<string, string | string[]>>(initial);
  const writes: { params: Record<string, unknown>; options?: { readonly replace?: boolean } }[] =
    [];
  const searchParams = new Proxy({} as Record<string, string | string[] | undefined>, {
    get: (_target, key) => query()[key as string],
  });
  const write = (
    params: Record<string, string | string[] | null>,
    options?: { readonly replace?: boolean },
  ) => {
    writes.push(options === undefined ? { params } : { params, options });
    const next = { ...query() };
    for (const [key, value] of Object.entries(params))
      if (value === null) delete next[key];
      else next[key] = value;
    setQuery(next);
  };
  return { searchParams, write, writes, navigate: setQuery };
}

const URL_FIELDS = [
  { name: "status", label: "Status", kind: "enum", options: ["todo", "done"] },
  { name: "urgent", label: "Urgent", kind: "boolean" },
  { name: "points", label: "Points", kind: "number" },
] as const;
const OPEN_PRESET = [{ label: "Open", conditions: [{ status: { in: ["todo"] } }] }];
const pressedPills = (host: HTMLElement) =>
  [...host.querySelectorAll<HTMLElement>("[data-pressed]")].map((button) => button.textContent);
const button = (host: HTMLElement, label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent === label,
  )!;

test("URL filters: the first load and the bar read the URL's query; a value the list cannot take is ignored", async () => {
  const url = fakeUrl({
    status: ["done", "blocked"],
    urgent: "maybe",
    points: "3..many",
    preset: ["Open", "Closed"],
    q: "docs",
  });
  const loads: Readonly<Record<string, unknown>>[] = [];
  const host = await render(() => (
    <RecordListView
      page={(filters) => {
        loads.push(filters);
        return { rows: TASKS };
      }}
      searchParams={url.searchParams}
      onSearchParamsChange={url.write}
      presentation="table"
      titleKey="title"
      searchPlaceholder="Search tasks"
      filterFields={URL_FIELDS}
      filterPresets={OPEN_PRESET}
    />
  ));
  await settleUntil(() => host.querySelectorAll("tbody tr").length === 1);
  expect(loads).toEqual([
    {
      and: [
        { status: { in: ["done"] } },
        { points: { greater_than_equal: 3 } },
        { status: { in: ["todo"] } },
      ],
    },
  ]);
  expect(pressedPills(host)).toEqual(["done", "Any", "Open"]);
  expect(host.querySelector("[data-filter-field=points]")!.textContent).toContain("≥ 3");
  expect(host.querySelector<HTMLInputElement>('input[type="search"]')!.value).toBe("docs");
  // The search box filters the loaded rows by the URL's text.
  expect(cellText(host).map((row) => row.split("|")[0])).toEqual(["Write docs"]);
  expect(url.writes).toEqual([]);
});

test("URL filters: a pick writes one key per field; another query (Back, Forward) makes the bar again and reloads", async () => {
  const url = fakeUrl();
  const loads: Readonly<Record<string, unknown>>[] = [];
  const host = await render(() => (
    <RecordListView
      page={(filters) => {
        loads.push(filters);
        return { rows: TASKS };
      }}
      searchParams={url.searchParams}
      onSearchParamsChange={url.write}
      presentation="table"
      titleKey="title"
      filterFields={URL_FIELDS}
      filterPresets={OPEN_PRESET}
    />
  ));
  await settleUntil(() => host.querySelectorAll("tbody tr").length === 3);
  const bar = host.querySelector("[data-filter-field=status]");
  button(host, "done").click();
  await settleUntil(() => url.writes.length === 1);
  // A pick is an entry of its own.
  expect(url.writes[0]).toEqual({
    params: { status: ["done"], urgent: null, points: null, preset: null },
    options: { replace: false },
  });
  await settleUntil(() => loads.length === 2);
  expect(loads[1]).toEqual({ and: [{ status: { in: ["done"] } }] });
  // The bar's own pick keeps the bar.
  expect(host.querySelector("[data-filter-field=status]")).toBe(bar);
  button(host, "Yes").click();
  await settleUntil(() => url.writes.length === 2);
  expect(url.writes[1]!.params).toEqual({
    status: ["done"],
    urgent: "true",
    points: null,
    preset: null,
  });
  await settleUntil(() => loads.length === 3);
  // Back: the URL holds the first pick again.
  url.navigate({ status: "done" });
  await settleUntil(() => loads.length === 4);
  expect(loads[3]).toEqual({ and: [{ status: { in: ["done"] } }] });
  await settleUntil(() => host.querySelector("[data-filter-field=status]") !== bar);
  expect(pressedPills(host)).toEqual(["done", "Any"]);
  // Back again: nothing picked.
  url.navigate({});
  await settleUntil(() => loads.length === 5);
  expect(loads[4]).toEqual({});
  await settleUntil(() => pressedPills(host).join() === "Any");
  // Forward to a preset link.
  url.navigate({ preset: "Open" });
  await settleUntil(() => loads.length === 6);
  expect(loads[5]).toEqual({ and: [{ status: { in: ["todo"] } }] });
  await settleUntil(() => pressedPills(host).includes("Open"));
  expect(url.writes).toHaveLength(2);
});

test("URL filters: Clear filters removes the bar's keys; the search box writes q, a new search as a new entry", async () => {
  const url = fakeUrl({ status: "done", other: "kept" });
  const host = await render(() => (
    <RecordListView
      page={(filters) => ({ rows: Object.keys(filters).length === 0 ? TASKS : [] })}
      searchParams={url.searchParams}
      onSearchParamsChange={url.write}
      presentation="table"
      titleKey="title"
      searchPlaceholder="Search tasks"
      filterFields={URL_FIELDS}
      filterPresets={OPEN_PRESET}
    />
  ));
  await settleUntil(() => host.textContent!.includes("No record matches the filters."));
  button(host, "Clear filters").click();
  await settleUntil(() => url.writes.length === 1);
  expect(url.writes[0]).toEqual({
    params: { status: null, urgent: null, points: null, preset: null },
  });
  await settleUntil(() => host.querySelectorAll("tbody tr").length === 3);
  const search = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  for (const value of ["s", "sh", ""]) {
    search.value = value;
    search.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await settle();
  }
  expect(url.writes.slice(1)).toEqual([
    { params: { q: "s" }, options: { replace: false } },
    { params: { q: "sh" }, options: { replace: true } },
    { params: { q: null }, options: { replace: true } },
  ]);
  // A later URL text replaces the box's.
  url.navigate({ other: "kept", q: "fix" });
  await settleUntil(() => search.value === "fix");
  expect(cellText(host).map((row) => row.split("|")[0])).toEqual(["Fix login"]);
});

test("URL filters: urlFilters false, or no setter, keeps the filters off the URL", async () => {
  for (const off of [{ urlFilters: false }, { onSearchParamsChange: undefined }]) {
    const url = fakeUrl({ status: "done" });
    const loads: Readonly<Record<string, unknown>>[] = [];
    const host = await render(() => (
      <RecordListView
        page={(filters) => {
          loads.push(filters);
          return { rows: TASKS };
        }}
        searchParams={url.searchParams}
        onSearchParamsChange={url.write}
        presentation="table"
        titleKey="title"
        filterFields={URL_FIELDS}
        {...off}
      />
    ));
    await settleUntil(() => host.querySelectorAll("tbody tr").length === 3);
    expect(loads).toEqual([{}]);
    button(host, "todo").click();
    await settleUntil(() => loads.length === 2);
    expect(loads[1]).toEqual({ and: [{ status: { in: ["todo"] } }] });
    expect(url.writes).toEqual([]);
    mounted.pop()!.dispose();
  }
});

test("bulk actions add row checkboxes and read the selection; pages follow pageSize", async () => {
  const host = await render(() => (
    <RecordListView
      page={() => ({ rows: TASKS })}
      presentation="table"
      titleKey="title"
      pageSize={2}
      bulkActions={(selectedIds) => <span data-testid="bulk">{selectedIds().join(",")}</span>}
    />
  ));
  await settleUntil(() => host.querySelectorAll("tbody tr").length === 2);
  expect(pageText(host)).toBe("1\u20132 of 3");
  host.querySelector<HTMLButtonElement>('button[aria-label="Next page"]')!.click();
  await settleUntil(() => pageText(host) === "3\u20133 of 3");
  expect(cellText(host).map((row) => row.split("|")[1])).toEqual(["Write docs"]);
  host.querySelector<HTMLInputElement>("tbody tr input[type=checkbox]")!.click();
  await settleUntil(() => host.querySelector("[data-testid=bulk]") !== null);
  expect(text(host, "[data-testid=bulk]")).toEqual(["t2"]);
});

test("render props are called again after they change; equal new props keep the table's rows and page", async () => {
  const [label, setLabel] = createSignal("Edit");
  const [href, setHref] = createSignal("/tasks");
  const fills = () => ({
    rows: TASKS.map((row) => ({ ...row })),
    columns: [{ key: "title", header: "Title" }],
  });
  const [props, setProps] = createSignal(fills());
  const host = await render(() => (
    <RecordListView
      page={() => ({ rows: props().rows })}
      presentation="table"
      titleKey="title"
      columns={props().columns}
      pageSize={2}
      titleHref={(row) => `${href()}/${row.id}`}
      rowActions={(rowId) => <span data-testid="action">{`${label()} ${rowId}`}</span>}
    />
  ));
  await settleUntil(() => host.querySelectorAll("tbody tr").length === 2);
  host.querySelector<HTMLButtonElement>('button[aria-label="Next page"]')!.click();
  await settleUntil(() => pageText(host) === "3\u20133 of 3");
  const row = host.querySelector("tbody tr")!;
  setProps(fills());
  flush();
  await tick();
  flush();
  expect(host.querySelector("tbody tr")).toBe(row);
  expect(pageText(host)).toBe("3\u20133 of 3");
  setLabel("Change");
  setHref("/board");
  flush();
  expect(text(host, "[data-testid=action]")).toEqual(["Change t2"]);
  expect(host.querySelector("tbody a")?.getAttribute("href")).toBe("/board/t2");
  // New content does change the rows.
  setProps({ ...fills(), rows: [{ ...TASKS[1]!, title: "Write the docs" }] });
  await settleUntil(() => cellText(host).join() === "Write the docs|Change t2");
});

const titles = (host: HTMLElement) => cellText(host).map((row) => row.split("|")[0]);
const cardIds = (host: HTMLElement) =>
  [...host.querySelectorAll("[data-row-id]")].map((card) => card.getAttribute("data-row-id"));

test.each(["table", "cards"] as const)(
  "%s: a mounted view follows new pageSize, sortKey and sortDescending",
  async (presentation) => {
    const [seed, setSeed] = createSignal<{
      pageSize: number;
      sortKey: string;
      sortDescending: boolean;
    }>({ pageSize: 2, sortKey: "title", sortDescending: false });
    const host = await render(() => (
      <RecordListView
        page={() => ({ rows: TASKS })}
        presentation={presentation}
        titleKey="title"
        pageSize={seed().pageSize}
        sortKey={seed().sortKey}
        sortDescending={seed().sortDescending}
      />
    ));
    const order = () => (presentation === "table" ? titles(host) : cardIds(host));
    if (presentation === "table") {
      await settleUntil(() => order().join() === "Fix login,Ship it");
      setSeed((last) => ({ ...last, sortDescending: true }));
      await settleUntil(() => order().join() === "Write docs,Ship it");
      setSeed((last) => ({ ...last, pageSize: 3 }));
      await settleUntil(() => order().join() === "Write docs,Ship it,Fix login");
      setSeed({ pageSize: 3, sortKey: "status", sortDescending: false });
      await settleUntil(() => order()[0] === "Write docs" && order().length === 3);
      setSeed({ pageSize: 3, sortKey: "status", sortDescending: true });
      await settleUntil(() => order()[2] === "Write docs");
    } else {
      await settleUntil(() => order().join() === "t1,t3,t2");
      setSeed((last) => ({ ...last, sortDescending: true }));
      await settleUntil(() => order().join() === "t2,t3,t1");
      setSeed((last) => ({ ...last, sortKey: "status", sortDescending: false }));
      await settleUntil(() => order()[0] === "t2");
    }
  },
);

test("equal pageSize and sort values keep the user's sort, page number and table rows", async () => {
  const seed = () => ({ pageSize: 2, sortKey: "title", sortDescending: false });
  const [props, setProps] = createSignal(seed());
  const host = await render(() => (
    <RecordListView
      page={() => ({ rows: TASKS })}
      presentation="table"
      titleKey="title"
      columns={[{ key: "title", header: "Title" }]}
      pageSize={props().pageSize}
      sortKey={props().sortKey}
      sortDescending={props().sortDescending}
    />
  ));
  await settleUntil(() => titles(host).join() === "Fix login,Ship it");
  // The user's own sort: Title, descending.
  host.querySelector<HTMLButtonElement>("th button")!.click();
  await settleUntil(() => titles(host).join() === "Write docs,Ship it");
  host.querySelector<HTMLButtonElement>('button[aria-label="Next page"]')!.click();
  await settleUntil(() => pageText(host) === "3–3 of 3");
  const row = host.querySelector("tbody tr")!;
  setProps(seed());
  await settle();
  expect(host.querySelector("tbody tr")).toBe(row);
  expect(pageText(host)).toBe("3–3 of 3");
  expect(titles(host)).toEqual(["Fix login"]);
});

test("toolbarActions keeps its node and state while the parent passes other props again", async () => {
  const [rows, setRows] = createSignal<readonly object[]>(TASKS);
  const [pageSize, setPageSize] = createSignal(10);
  const host = await render(() => (
    <RecordListView
      page={() => ({ rows: rows() })}
      presentation="table"
      titleKey="title"
      columns={[{ key: "title", header: "Title" }]}
      pageSize={pageSize()}
      toolbarActions={<input data-testid="tool" />}
    />
  ));
  await settleUntil(() => host.querySelectorAll("tbody tr").length === 3);
  const tool = host.querySelector<HTMLInputElement>("[data-testid=tool]")!;
  tool.value = "typed";
  // Equal rows, new rows, and a new page size that makes the table again.
  setRows(TASKS.map((row) => ({ ...row })));
  await settle();
  setRows(TASKS.slice(0, 2));
  await settleUntil(() => host.querySelectorAll("tbody tr").length === 2);
  setPageSize(1);
  await settleUntil(() => host.querySelectorAll("tbody tr").length === 1);
  expect(host.querySelector("[data-testid=tool]")).toBe(tool);
  expect(tool.value).toBe("typed");
});

test("a pending page shows the rows skeleton inside the composite; its siblings stay", async () => {
  let resolve!: (page: { rows: typeof TASKS }) => void;
  const loaded = new Promise<{ rows: typeof TASKS }>((done) => (resolve = done));
  const host = await render(() => {
    const page = createMemo(async () => await loaded);
    return (
      <main>
        <p data-testid="sibling">Page</p>
        <RecordListView page={page} presentation="table" titleKey="title" />
      </main>
    );
  });
  expect(
    host.querySelector("main section [data-slot=loading-state][data-shape=rows]"),
  ).not.toBeNull();
  expect(text(host, "[data-testid=sibling]")).toEqual(["Page"]);
  resolve({ rows: TASKS });
  await settleUntil(() => host.querySelectorAll("tbody tr").length === 3);
  expect(host.querySelector("[data-slot=loading-state]")).toBeNull();
});

// BUGS #6536: a page read that answered undefined threw: "reading 'aggregates'" before any page,
// "reading 'rows'" after one.
test.each(["table", "cards"] as const)(
  "a page read that answers undefined shows no rows and no fault, before the first page and after one (%s)",
  async (presentation) => {
    const [page, setPage] = createSignal<{ rows: typeof TASKS } | undefined>(undefined);
    const host = await render(() => (
      <RecordListView
        page={() => page() as { rows: typeof TASKS }}
        presentation={presentation}
        titleKey="title"
        aggregateColumns={[{ key: "notes", header: "Notes", aggregate: "count" }]}
        toolbarActions={<button type="button">Export</button>}
      />
    ));
    expect(host.querySelector("[data-slot=error-state]")).toBeNull();
    expect(host.querySelectorAll("tbody tr, [data-row-id]").length).toBe(0);
    setPage({ rows: TASKS });
    await settleUntil(() => host.querySelectorAll("tbody tr, [data-row-id]").length === 3);
    expect(host.querySelector("[data-slot=error-state]")).toBeNull();
    // After a page, an undefined one shows no rows either.
    setPage(undefined);
    await settleUntil(() => host.querySelectorAll("tbody tr, [data-row-id]").length === 0);
    expect(host.querySelector("[data-slot=error-state]")).toBeNull();
  },
);

// One failed list leaves the page around it: the composite's own Errored replaces what its loading
// state replaces, the rows, and Try again reads the page again.
test.each(["table", "cards"] as const)(
  "a failed page shows ErrorState in place of the %s; siblings and toolbar actions above cards stay; Try again shows the rows",
  async (presentation) => {
    let reads = 0;
    const host = await render(() => (
      <main>
        <p data-testid="sibling">Page</p>
        <RecordListView
          page={async () => {
            reads += 1;
            if (reads === 1) throw lost();
            return { rows: TASKS };
          }}
          presentation={presentation}
          titleKey="title"
          toolbarActions={<button type="button">Export</button>}
        />
      </main>
    ));
    await settleUntil(() => host.querySelector("[data-slot=error-state]") !== null);
    expect(host.querySelector("main section > [data-slot=error-state]")?.textContent).toBe(
      "Something went wrong.Could not reach the server.Try again",
    );
    expect(text(host, "[data-testid=sibling]")).toEqual(["Page"]);
    // Cards keep their toolbar row above the boundary; a table's toolbar is part of the table.
    expect(text(host, "button")).toEqual(
      presentation === "cards" ? ["Export", "Try again"] : ["Try again"],
    );
    tryAgain(host).click();
    await settleUntil(() =>
      presentation === "table"
        ? host.querySelectorAll("tbody tr").length === 3
        : host.querySelectorAll("[data-row-id]").length === 3,
    );
    expect(host.querySelector("[data-slot=error-state]")).toBeNull();
    expect(reads).toBe(2);
  },
);

// BUGS #6516: offline, a relationship filter printed `Contact: KST_SERVER_OPERATION_OUTCOME_UNKNOWN:
// ...` and never loaded again. Its chip shows ErrorState, the rows stay, and Try again loads it.
test("a relationship filter whose options got no answer shows ErrorState with no code text; Try again loads them", async () => {
  let loads = 0;
  const host = await render(() => (
    <RecordListView
      page={() => ({ rows: TASKS })}
      presentation="table"
      titleKey="title"
      filterFields={[{ name: "contactId", label: "Contact", kind: "relationship" }]}
      loadFilterOptions={async (field) => {
        loads += 1;
        if (loads === 1) throw lost();
        return field === "contactId" ? [{ value: "c1", label: "Ada" }] : [];
      }}
    />
  ));
  await settleUntil(() => host.querySelector("[data-slot=error-state]") !== null);
  const chip = host.querySelector('[data-filter-field="contactId"]')!;
  expect(chip.textContent).toBe(
    "Contact:Something went wrong.Could not reach the server.Try again",
  );
  expect(host.textContent).not.toContain("KST_");
  expect(host.querySelectorAll("tbody tr")).toHaveLength(3);
  tryAgain(host).click();
  await settleUntil(() => host.querySelector("[data-slot=error-state]") === null);
  expect(loads).toBe(2);
  expect(host.querySelector('[data-filter-field="contactId"]')?.textContent).toBe("Contact");
  expect(host.querySelectorAll("tbody tr")).toHaveLength(3);
});

// A view composite's copy rewrites its relative imports to `karst/catalog`, so each must name a
// public export that the catalog barrel takes from the same module; other imports are Solid's, and
// `Title` from `@solidjs/meta`: a created project declares that package and its pages import
// `Title` from it, so the copy, a project module, may too.
test.each(["record-detail-view", "record-list-view"])(
  "%s imports only public karst/catalog exports, Solid and Title",
  (name) => {
    const root = join(import.meta.dirname, "../src");
    const exportsOf = (file: string) => {
      const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
      return source.statements.flatMap((statement) => {
        if (!ts.isExportDeclaration(statement)) return [];
        const from = (statement.moduleSpecifier as ts.StringLiteral | undefined)?.text;
        // `export * from` re-exports every name of its module.
        if (statement.exportClause === undefined) return [{ name: "*", from }];
        return ts.isNamedExports(statement.exportClause)
          ? statement.exportClause.elements.map((element) => ({ name: element.name.text, from }))
          : [];
      });
    };
    const publicNames = new Set(exportsOf(join(root, "index.ts")).map((row) => row.name));
    const barrel = exportsOf(join(root, "solid/index.ts"));
    const file = join(root, "solid/composite", `${name}.tsx`);
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
    const refused: string[] = [];
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement)) continue;
      const from = (statement.moduleSpecifier as ts.StringLiteral).text;
      if (from === "solid-js" || from === "@solidjs/web") continue;
      const clause = statement.importClause;
      const named = clause?.namedBindings;
      if (from === "@solidjs/meta") {
        const names =
          named !== undefined && ts.isNamedImports(named)
            ? named.elements.map((element) => element.getText(source))
            : [];
        if (clause?.isTypeOnly === true || clause?.name !== undefined || names.join() !== "Title")
          refused.push(`${names.join() || "?"} from ${from}`);
        continue;
      }
      if (
        !from.startsWith(".") ||
        clause === undefined ||
        clause.isTypeOnly ||
        clause.name !== undefined ||
        named === undefined ||
        !ts.isNamedImports(named)
      ) {
        refused.push(from);
        continue;
      }
      const module = `./${relative(join(root, "solid"), resolve(dirname(file), from))}`;
      for (const element of named.elements) {
        const imported = (element.propertyName ?? element.name).text;
        if (
          element.isTypeOnly ||
          !publicNames.has(imported) ||
          !barrel.some((row) => (row.name === imported || row.name === "*") && row.from === module)
        )
          refused.push(`${imported} from ${from}`);
      }
    }
    expect(refused).toEqual([]);
  },
);
