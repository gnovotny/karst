// @vitest-environment jsdom
// KanbanBoard's markup and states. jsdom has no layout, so dragging, the held move and a failed move
// are Chrome's (`packages/client-compiler/test/catalog-kanban-calendar-browser.test.ts`).
import { createSignal, flush } from "solid-js";
import { actionDepth } from "solid-js/internal";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";

import { ActionButton } from "../src/solid/composite/action-menu";
import { KanbanBoard } from "../src/solid/composite/kanban-board";
import { LoadingState } from "../src/solid/composite/loading-state";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

let restoreDom: (() => void) | undefined;
beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());

const mounted: Array<{ dispose: () => void }> = [];
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
});

type Task = { id: string; title: string; status: string | null; owner: string };

const COLUMNS = [
  { id: "todo", label: "To do", color: "blue" },
  { id: "done", label: "Done" },
  { id: "", label: "No status" },
] as const;

const TASKS: Task[] = [
  { id: "a", title: "Write brief", status: "todo", owner: "Ana" },
  { id: "b", title: "Ship", status: "done", owner: "Ben" },
  { id: "c", title: "Plan", status: "todo", owner: "Cy" },
  { id: "x", title: "Archived", status: "archived", owner: "Ana" },
];

const board = (rows: () => readonly Task[], onMove?: () => void) =>
  mount(() => (
    <KanbanBoard
      columns={COLUMNS}
      data={rows()}
      getRowId={(row) => row.id}
      getColumnId={(row) => row.status ?? ""}
      titleKey="title"
      descriptionKey="status"
      colors={[{ key: "status", value: "todo", color: "blue" }]}
      onMove={onMove}
      content={(row) => <button type="button">Open {row.owner}</button>}
    />
  ));

/** The plugin's hidden instructions and live region. */
const a11yNodes = () => document.querySelectorAll('[id^="dnd-kit-"]').length;

const cards = (host: HTMLElement, column: string) =>
  [...host.querySelectorAll(`[data-column="${column}"] [data-card]`)].map(
    (card) => (card as HTMLElement).dataset.card,
  );

test("columns in order with counts; cards in data order; a row of no listed column is not shown", async () => {
  const m = board(() => TASKS);
  mounted.push(m);
  flush();
  await tick();
  const heads = [...m.host.querySelectorAll("[data-column] h2")].map((head) => head.textContent);
  expect(heads).toEqual(["To do2", "Done1", "No status0"]);
  // A colored column's label is a Badge in its hue.
  expect(m.host.querySelector('[data-column="todo"] h2 .bg-tag-blue')?.textContent).toBe("To do");
  expect(cards(m.host, "todo")).toEqual(["a", "c"]);
  expect(cards(m.host, "done")).toEqual(["b"]);
  expect(m.host.querySelector('[data-card="x"]')).toBeNull();
  // The description field shows under the title, in its value's hue.
  expect(m.host.querySelector('[data-card="a"] .bg-tag-blue')?.textContent).toBe("todo");
  // An empty column says so in muted text.
  expect(
    m.host.querySelector('[data-column=""] [data-slot="kanban-empty"]')?.textContent?.trim(),
  ).toBe("No cards.");
});

test("each card is a list item holding a drag button and the content beside it", async () => {
  const m = board(
    () => TASKS,
    () => {},
  );
  mounted.push(m);
  flush();
  const list = m.host.querySelector<HTMLUListElement>('[data-column="todo"] ul')!;
  // The list is named by its column heading and keeps list semantics: no role on the items.
  expect(document.getElementById(list.getAttribute("aria-labelledby")!)?.textContent).toBe(
    "To do2",
  );
  const card = list.querySelector<HTMLLIElement>("li[data-card=a]")!;
  expect(card.hasAttribute("role")).toBe(false);
  const handle = card.querySelector<HTMLButtonElement>("button[data-card-handle]")!;
  expect(handle.textContent).toBe("Write brief");
  await waitUntil(() => handle.getAttribute("aria-roledescription") === "draggable");
  // The keyboard instructions describe the handle.
  expect(document.getElementById(handle.getAttribute("aria-describedby")!)?.textContent).toContain(
    "press space",
  );
  expect(card.hasAttribute("aria-roledescription")).toBe(false);
  expect(handle.getAttribute("aria-disabled")).toBe("false");
  // The content is not inside the drag button.
  const open = [...card.querySelectorAll("button")].find((b) => b.textContent === "Open Ana")!;
  expect(handle.contains(open)).toBe(false);
});

test("without onMove the cards do not drag", async () => {
  const m = board(() => TASKS);
  mounted.push(m);
  flush();
  const handle = m.host.querySelector('[data-card="a"] [data-card-handle]')!;
  await waitUntil(() => handle.hasAttribute("aria-disabled"));
  expect(handle.getAttribute("aria-disabled")).toBe("true");
});

test("cards follow row changes, keep their content mounted, and disposal removes the a11y nodes", async () => {
  const [rows, setRows] = createSignal<readonly Task[]>(TASKS);
  const m = board(rows);
  flush();
  await waitUntil(() => a11yNodes() === 2);
  const region = document.querySelector('[id^="dnd-kit-announcement-"]')!;
  const open = m.host.querySelector('[data-card="a"] button:not([data-card-handle])');
  // A refetch with a new title keeps the card's content mounted.
  setRows(TASKS.map((row) => (row.id === "a" ? { ...row, title: "Brief" } : row)));
  flush();
  await tick();
  expect(m.host.querySelector('[data-card="a"] [data-card-handle]')?.textContent).toBe("Brief");
  expect(m.host.querySelector('[data-card="a"] button:not([data-card-handle])')).toBe(open);
  // A new column moves the card.
  setRows(TASKS.map((row) => (row.id === "a" ? { ...row, status: "done" } : row)));
  flush();
  await tick();
  expect(cards(m.host, "done")).toEqual(["a", "b"]);
  expect(cards(m.host, "todo")).toEqual(["c"]);
  m.dispose();
  flush();
  expect(region.isConnected).toBe(false);
});

const menuItems = (): string[] =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(
    (item) => item.textContent?.trim() ?? "",
  );

async function settle(): Promise<void> {
  flush();
  await tick();
  flush();
}

test("fields show under the title as header and value, leaving out the title and empty values", async () => {
  const rows: Task[] = [
    { id: "a", title: "Write brief", status: "todo", owner: "Ana" },
    { id: "b", title: "Ship", status: "todo", owner: "" },
  ];
  const m = mount(() => (
    <KanbanBoard
      columns={COLUMNS}
      data={rows}
      getRowId={(row) => row.id}
      getColumnId={(row) => row.status ?? ""}
      titleKey="title"
      fields={[
        { key: "title", header: "Title" },
        { key: "owner", header: "Owner" },
        { key: "status", header: "Status" },
      ]}
      colors={[{ key: "status", value: "todo", color: "blue" }]}
    />
  ));
  mounted.push(m);
  await settle();
  const fields = (id: string) =>
    [...m.host.querySelectorAll<HTMLElement>(`[data-card="${id}"] [data-field]`)].map((field) => [
      field.dataset.field,
      field.textContent,
    ]);
  expect(fields("a")).toEqual([
    ["owner", "OwnerAna"],
    ["status", "Statustodo"],
  ]);
  expect(fields("b")).toEqual([["status", "Statustodo"]]);
  // An enum value keeps its hue.
  expect(
    m.host.querySelector('[data-card="a"] [data-field="status"] .bg-tag-blue')?.textContent,
  ).toBe("todo");
  // Without onMove or actions a card has no menu.
  expect(m.host.querySelector('[data-card="a"] [data-slot="action-menu"] button')).toBeNull();
});

test("a boolean field and description show Yes or No; a null one is left out", async () => {
  const rows = [
    { id: "a", title: "Write brief", status: "todo", urgent: true },
    { id: "b", title: "Ship", status: "todo", urgent: false },
    { id: "c", title: "Plan", status: "todo", urgent: null },
  ];
  const m = mount(() => (
    <KanbanBoard
      columns={COLUMNS}
      data={rows}
      getRowId={(row) => row.id}
      getColumnId={(row) => row.status}
      titleKey="title"
      descriptionKey="urgent"
      fields={[{ key: "urgent", header: "Urgent" }]}
    />
  ));
  mounted.push(m);
  await settle();
  const field = (id: string) =>
    m.host.querySelector(`[data-card="${id}"] [data-field="urgent"]`)?.textContent;
  expect(field("a")).toBe("UrgentYes");
  expect(field("b")).toBe("UrgentNo");
  expect(field("c")).toBeUndefined();
  expect(m.host.querySelector('[data-card="b"]')?.textContent).not.toMatch(/true|false/);
});

test("a boolean title reads Yes or No in the card's menu name, as in move announcements", async () => {
  const rows = [
    { id: "a", status: "todo", urgent: true },
    { id: "b", status: "todo", urgent: false },
  ];
  const m = mount(() => (
    <KanbanBoard
      columns={COLUMNS}
      data={rows}
      getRowId={(row) => row.id}
      getColumnId={(row) => row.status}
      titleKey="urgent"
      onMove={() => {}}
    />
  ));
  mounted.push(m);
  await settle();
  const menu = (id: string) =>
    m.host
      .querySelector(`[data-card="${id}"] [data-slot="action-menu"] button`)
      ?.getAttribute("aria-label");
  expect(menu("a")).toBe("Actions for Yes");
  expect(menu("b")).toBe("Actions for No");
});

test("a card's menu leads with a move to every other column, then its actions; a move runs onMove and holds the card there", async () => {
  const moves: Array<[string, string]> = [];
  let resolve: (() => void) | undefined;
  const m = mount(() => (
    <KanbanBoard
      columns={COLUMNS}
      data={TASKS}
      getRowId={(row) => row.id}
      getColumnId={(row) => row.status ?? ""}
      titleKey="title"
      onMove={(id, column) => {
        moves.push([id, actionDepth > 0 ? column : `${column} outside an action`]);
        return new Promise<void>((done) => {
          resolve = done;
        });
      }}
      actions={(row) => <ActionButton onClick={() => {}}>Open {row.owner}</ActionButton>}
    />
  ));
  mounted.push(m);
  await settle();
  const trigger = m.host.querySelector<HTMLElement>(
    '[data-card="a"] [data-slot="action-menu"] button',
  )!;
  expect(trigger.getAttribute("aria-label")).toBe("Actions for Write brief");
  // The menu is not inside the drag button.
  expect(m.host.querySelector('[data-card="a"] [data-card-handle]')!.contains(trigger)).toBe(false);
  trigger.focus();
  trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await waitUntil(() => menuItems().length > 0);
  await settle();
  expect(menuItems()).toEqual(["Move to Done", "Move to No status", "Open Ana"]);
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (element) => element.textContent?.trim() === "Move to Done",
  )!;
  item.focus();
  item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await settle();
  expect(moves).toEqual([["a", "done"]]);
  // Held in its new column while the update is pending.
  expect(cards(m.host, "done")).toEqual(["a", "b"]);
  expect(cards(m.host, "todo")).toEqual(["c"]);
  resolve?.();
});

// The move's own row write lands inside its action: the move settles at the rows before it, so the
// next row list places the card even when someone moved it back.
test("a synchronous onMove settles at once: the next rows place the card", async () => {
  const [rows, setRows] = createSignal<readonly Task[]>(TASKS);
  const place = (id: string, status: string) =>
    setRows((current) => current.map((row) => (row.id === id ? { ...row, status } : row)));
  const m = mount(() => (
    <KanbanBoard
      columns={COLUMNS}
      data={rows()}
      getRowId={(row) => row.id}
      getColumnId={(row) => row.status ?? ""}
      titleKey="title"
      onMove={(id, column) => void place(id, column)}
    />
  ));
  mounted.push(m);
  await settle();
  const trigger = m.host.querySelector<HTMLElement>(
    '[data-card="a"] [data-slot="action-menu"] button',
  )!;
  trigger.focus();
  trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await waitUntil(() => menuItems().length > 0);
  await settle();
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (element) => element.textContent?.trim() === "Move to Done",
  )!;
  item.focus();
  item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await settle();
  expect(cards(m.host, "done")).toEqual(["a", "b"]);
  // Someone moves it back: the board follows the rows instead of holding the move.
  place("a", "todo");
  await settle();
  expect(cards(m.host, "todo")).toEqual(["a", "c"]);
});

test("columns rebuilt with the same ids keep each card's menu mounted; an untitled card's menu is Actions for record", async () => {
  const [rows, setRows] = createSignal<readonly Task[]>(TASKS);
  let menus = 0;
  // As RecordKanban does, a new columns array with new objects on every data change.
  const m = mount(() => (
    <KanbanBoard
      columns={rows().length >= 0 ? COLUMNS.map((column) => ({ ...column })) : []}
      data={rows()}
      getRowId={(row) => row.id}
      getColumnId={(row) => row.status ?? ""}
      titleKey="title"
      onMove={() => {}}
      actions={() => {
        menus += 1;
        return <ActionButton onClick={() => {}}>Edit</ActionButton>;
      }}
    />
  ));
  mounted.push(m);
  await settle();
  const built = menus;
  const trigger = (id: string) =>
    m.host.querySelector<HTMLElement>(`[data-card="${id}"] [data-slot="action-menu"] button`);
  const before = trigger("a");
  expect(before).not.toBeNull();
  setRows(TASKS.map((row) => (row.id === "c" ? { ...row, title: "" } : row)));
  await settle();
  expect(trigger("a")).toBe(before);
  expect(menus).toBe(built);
  expect(trigger("c")?.getAttribute("aria-label")).toBe("Actions for record");
});

test("below sm the columns stack at full width; from sm they share the row, each at least 14 rem", () => {
  const m = board(() => TASKS);
  mounted.push(m);
  flush();
  const column = m.host.querySelector<HTMLElement>("[data-column]")!;
  const row = column.parentElement!;
  expect(row.classList.contains("flex-col")).toBe(true);
  expect(row.classList.contains("sm:flex-row")).toBe(true);
  expect(
    [...column.classList].filter((name) => /^(?:sm:)?(?:w-|min-w-|flex-1|basis-)/u.test(name)),
  ).toEqual(["w-full", "sm:w-auto", "sm:min-w-56", "sm:flex-1", "sm:basis-0"]);
});

test("LoadingState has a board and a month shape", () => {
  const m = mount(() => (
    <>
      <LoadingState shape="board" />
      <LoadingState shape="month" />
    </>
  ));
  mounted.push(m);
  flush();
  const regions = [...m.host.querySelectorAll<HTMLElement>('[role="status"]')];
  expect(regions.map((region) => region.dataset.shape)).toEqual(["board", "month"]);
  expect(regions[1]!.querySelector(".grid-cols-7")?.children.length).toBe(35);
});
