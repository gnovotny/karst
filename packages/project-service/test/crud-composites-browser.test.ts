/**
 * The record templates' rendered output on the real stack (project service, host child, Chrome),
 * held while the list composites plan moves their client logic into catalog composites.
 *
 * One project for the file: the CRUD blueprint makes `people`; the `TaskArea` recipe, with the live
 * run's parameters and `people` as assignees, makes the task list and record pages at /tasks, and a
 * second time at /board over the same collection; one update gives the task list filters (an enum
 * and a relationship), a search box and a bulk action, another turns the board list into cards with
 * a filter. Rows are seeded with `data_create`. Cases run in order and only add rows; a case that
 * changes an instance does so after every snapshot it would change.
 *
 * 1. Parity: the application's HTML in the states below, compared byte for byte with the files
 *    under `fixtures/crud-composites/`. `KARST_RECORD_CRUD_PARITY=1` writes the files instead.
 *    - The task list: empty (`list-empty`), three rows (`list-rows`), the row menu
 *      (`list-row-menu`), the create dialog (`list-create-dialog`) and its Assignee options
 *      (`list-create-assignee-options`), the edit dialog (`list-edit-dialog`), a filter that
 *      matches nothing (`list-filter-no-match`), the in-place case's prepared state without and
 *      with a selected row (`list-prepared`, `list-selected`).
 *    - A task's record page (`record`), its menu (`record-menu`), delete confirmation
 *      (`record-delete-confirm`) and edit dialog (`record-edit-dialog`).
 *    - Loading: the record page and the list while their data requests are held (`record-loading`,
 *      `list-loading`).
 *    - The board's cards (`list-cards`); then the board list with the fills the recipe leaves out
 *      (`list-variant`) and with a fixed filter that matches nothing (`list-variant-empty`).
 *    - The CRUD blueprint's list and record pages (`people-list`, `people-record`), and the record
 *      page with a related-records section (`record-sections`).
 *    Then the task list's filter and search in the URL: a pick's query survives a reload, Back and
 *    Forward step through it, and a link's query filters and searches the list.
 * 2. In-place update: what an open record page keeps across an `instance.update` of its fields,
 *    its document title among it, and what an open list keeps across one of its `emptyText` and of
 *    a row action's `label`. A record page's document title before and after its read answers.
 * 3. Under `KARST_RECORD_MEASUREMENTS=1` only: time to rows painted and script time of a cold
 *    navigation to the list with 200 rows.
 * 4. Copy: the served `RecordListView` and `RecordDetailView` texts written under
 *    `src/catalog/`, the list copy's title cell changed and imported by the board list's page,
 *    which renders it.
 * 5. Last, as it adds a task the earlier list counts do not hold: New on a person's related task
 *    list (`withCreate`) creates a task linked to that person, even when the request's form data
 *    names another.
 * 6. After it, as its pages join the navigation: a CRUD with `withReadOnlyPage` places its staff list at
 *    /admin and its read-only page at /menu, grouped by category, a vegan item's name badged
 *    Plant-based (`read-only-grouped`); with `readOnlyPresentation: "cards"` the same items are cards under
 *    the same groups, each price a line on its card (`read-only-cards`).
 * 7. Then a CRUD with `boardField` and no list page places its board at /cards (`board`), at the
 *    desktop width and at a phone's (`board-narrow`); Move to In progress in a card's menu moves the
 *    card and updates its row, which a reload shows.
 * 8. Then a CRUD of tickets and a Dashboard of them at /support: count cards, a chart by priority
 *    and the latest records (`dashboard`), and the page at phone width; with `chartValueLabels`,
 *    each bar's count is page text just above the bar.
 * 9. Then a CRUD of yoga classes whose read-only page at /classes books a class from each row's
 *    Book (`read-only-row-create`): the form asks the booking's name and email, a dialog confirms,
 *    and two bookings of a class's last spot sent at once save one; the full class reads Full. As cards
 *    (`read-only-row-create-cards`), each card keeps its Book or Full and shows its day, time and capacity.
 *    With `readOnlyTitleLinks`, each card's title opens its record page, headed by the class's name
 *    (the collection.create takes the CRUD's `titleField`), whose list link is the staff page, and
 *    Book still opens its form.
 * 10. Then, as it changes every page: the navigation layout. `app.update` `navLayout: "header"`
 *    puts the title and the links in a bar across the top, above the page (`shell-header`); at phone
 *    width the bar's Menu button opens the links in a sheet. The shell's `AppShellNav` `layout`
 *    `header-sidebar`, which wins over the app's, keeps the bar's title and puts the links in a
 *    sidebar under it (`shell-header-sidebar`).
 * 11. After it, as its pages join the navigation: a recipe's `hasMany` ingredients field refuses with
 *    the CRUD of a link collection; that CRUD, its own field renamed quantity, lists each recipe's
 *    ingredients with their quantities on its page and each ingredient's recipes on the
 *    ingredient's, and an `aggregateFields` count of the links reads Recipe count.
 * 12. After it, with no snapshot, as its pages join the navigation: the tool-library brief's tools as
 *    cards at /tool-library and its loans; one `instance.update` of the cards' `aggregateColumns`
 *    shows "On loan until" with the due date of each tool's latest loan, and no line on a tool
 *    without one.
 * 13. Then, with no snapshot: a CRUD of articles with `slugField` "title" serves each at
 *    /articles/<title slug>; titles and the board's Open link there, an unknown slug shows no record,
 *    a taken title refuses the create, a list row's Stage submenu changes its stage, a rename on its page keeps the page on the record while the
 *    list links the new slug, and two titles with one slug alert at that URL. Under file pages the
 *    record page is the route file `src/routes/articles/[title].tsx`.
 * 14. Then, with no snapshot: a CRUD of guides whose `slugField` is a dedicated `slug` field serves
 *    each guide at /guides/<slug> from `src/routes/guides/[slug].tsx`, its title linking there, and a
 *    list of the guides with plain titles opens the same page from each row's Open.
 * 15. Then, with no snapshot: a CRUD of expenses with a multiple enum `sharedBy` at /expenses; its
 *    filter bar's two picks put both in the URL and list exactly the records whose set holds either.
 *
 * Browser and host code come from the generated runtime fixture; test global setup rebuilds it
 * when its sources changed.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { readStarter } from "@karst/catalog/starters";
import { CHECKOUT_STARTERS } from "./checkout-starters.js";
import {
  cleanupLifecycle,
  lifecycleFixture,
  startRuntime,
  waitForServed,
  type Lane,
} from "./helpers/program-lifecycle.js";

const requireClient = createRequire(
  join(import.meta.dirname, "../../client-compiler/package.json"),
);
const { chromium } = requireClient("playwright") as typeof import("playwright");
type Browser = Awaited<ReturnType<typeof chromium.launch>>;
type Route = Parameters<Parameters<Awaited<ReturnType<Browser["newPage"]>>["route"]>[1]>[0];

const RECORD = process.env.KARST_RECORD_CRUD_PARITY === "1";
const MEASURE = process.env.KARST_RECORD_MEASUREMENTS === "1";
const FIXTURES = join(import.meta.dirname, "fixtures/crud-composites");
const VIEWPORT = { width: 1280, height: 900 };

let browser: Browser | undefined;
afterAll(async () => {
  await browser?.close();
  await cleanupLifecycle();
}, 120_000);

// ---- the project ----

const literal = (value: unknown) => ({ kind: "literal", value });
const scope = (name: string) => ({ kind: "scope-binding", name });

let invocation = 0;
/** One project agent tool call; its structured result. */
async function call(lane: Lane, name: string, args: Record<string, unknown>) {
  const result = await lane.runtime.agentComposition.surface.call(name, args, {
    revision: 1,
    transport: "mcp",
    attachment: { revision: 1, client: "pi", key: "crud-composites" },
    invocationId: `ati1_b3:${(++invocation).toString(16).padStart(32, "0")}`,
  });
  // An authoring result is its structured content; a data tool's is the result itself.
  // oxlint-disable-next-line typescript/no-explicit-any -- tool results are untyped JSON.
  const answer = result as { structuredContent?: any };
  return answer.structuredContent ?? answer;
}

/** One `application_write`, saved and served. */
async function write(lane: Lane, operations: readonly Record<string, unknown>[]) {
  const result = await call(lane, "application_write", { operations });
  expect(result.status, JSON.stringify(result)).toBe("saved");
  await waitForServed(lane, result.savedBasis.snapshot.head.seq);
  return result;
}

/** Every record id the project holds, in seed order; the parity snapshots replace them by ordinals. */
const recordIds: string[] = [];
async function seed(lane: Lane, collection: string, data: readonly Record<string, unknown>[]) {
  const created = await call(lane, "data_create", { collection, data });
  expect(created.outcome, JSON.stringify(created)).toBe("created");
  recordIds.push(...(created.ids as string[]));
  return created.ids as string[];
}

/** A partial child template fill: omitted slots keep their value. */
const child = (library: string, key: string, fills: Record<string, unknown>) => ({
  kind: "child-template",
  key,
  template: { library },
  fills,
});

/** An instance and the key of the child template one of its slots holds. */
interface Part {
  readonly id: string;
  readonly childKey: string;
}

/** An `instance.update` of the child template in `slot` of `part`. */
const updateChild = (
  lane: Lane,
  part: Part,
  slot: string,
  library: string,
  fills: Record<string, unknown>,
) =>
  write(lane, [
    {
      kind: "instance.update",
      id: part.id,
      changes: { fills: { [slot]: child(library, part.childKey, fills) } },
    },
  ]);
const updateList = (lane: Lane, part: Part, fills: Record<string, unknown>) =>
  updateChild(lane, part, "list", "RecordList", fills);

interface Stack {
  readonly lane: Lane;
  /** The task list page's `CollectionPage` instance and its `RecordList` child. */
  readonly tasksList: Part;
  /** The board list page's `CollectionPage` instance and its `RecordList` child. */
  readonly boardList: Part;
  /** The people record page's `RecordPage` instance and its `RecordDetail` child. */
  readonly personDetail: Part;
  /** The task record page's `RecordPage` instance and its `RecordDetail` child. */
  readonly taskDetail: Part;
  readonly people: readonly string[];
}

let started: Promise<Stack> | undefined;
/** Started by the first case: the lifecycle helpers poll with `expect.poll`, which runs only inside a test. */
const stack = () =>
  (started ??= (async () => {
    const starter = readStarter("empty", CHECKOUT_STARTERS);
    const selected = await lifecycleFixture(
      Object.fromEntries(starter.files.map((file) => [file.path, file.content])),
      { routing: starter.routing },
      [],
      // Typed declarations: the served copies read catalog component types (`RecordListView`
      // reads its preset entry off `FilterBar`'s props), which `any` stubs do not have.
      { builtCatalog: true, typedCatalog: true },
    );
    const lane = await startRuntime(selected);
    await waitForServed(lane, 0);
    await write(lane, [
      {
        kind: "assembly.create",
        blueprint: "CRUD",
        params: {
          collection: "people",
          titleField: "name",
          fields: [{ name: "name", type: "text", required: true }],
        },
      },
    ]);
    // The live run's parameters, with an assignee. A second area over the same collection gives a
    // list that is no assembly part, so it can show cards: a CRUD blueprint list cannot drop the
    // columns its blueprint fills (KST_SOURCE_REQUEST_INVALID).
    const taskArea = (area: string) => ({
      kind: "recipe.expand",
      recipe: "TaskArea",
      params: {
        area,
        collection: "task",
        withDueDate: false,
        withNotes: false,
        assignees: "people",
      },
    });
    await write(lane, [taskArea("tasks"), taskArea("board")]);
    const instances = (await call(lane, "template_instance_list", {})).instances as {
      id: string;
      path: string;
    }[];
    const partOf = async (path: string, slot: string): Promise<Part> => {
      const id = instances.find((row) => row.path === path)!.id;
      const read = await call(lane, "template_instance_read", { id });
      return { id, childKey: read.instance.record.fills[slot].key as string };
    };
    const tasksList = await partOf("src/routes/tasks/index.tsx", "list");
    const boardList = await partOf("src/routes/board/index.tsx", "list");
    const personDetail = await partOf("src/routes/people/[id].tsx", "detail");
    const taskDetail = await partOf("src/routes/tasks/[id].tsx", "detail");
    await write(lane, [
      {
        kind: "instance.update",
        id: boardList.id,
        changes: {
          fills: {
            list: child("RecordList", boardList.childKey, {
              presentation: literal("cards"),
              filterFields: literal([{ name: "status", label: "Status", kind: "enum" }]),
            }),
          },
        },
      },
      {
        kind: "instance.update",
        id: tasksList.id,
        changes: {
          fills: {
            list: child("RecordList", tasksList.childKey, {
              filterFields: literal([
                { name: "status", label: "Status", kind: "enum" },
                { name: "assigneeId", label: "Assignee", kind: "relationship" },
              ]),
              searchPlaceholder: literal("Search tasks"),
              bulkAction: child("BulkRemoveAction", "c:bulk", {
                selectedIds: scope("selectedIds"),
              }),
            }),
          },
        },
      },
    ]);
    const people = await seed(lane, "people", [
      { name: "Ada Lovelace" },
      { name: "Grace Hopper" },
      { name: "Linus Torvalds" },
    ]);
    return { lane, tasksList, boardList, personDetail, taskDetail, people };
  })());

// ---- the page ----

/** A fresh browser context's page at `path`, with its errors and a condition wait that dumps the page. */
async function openPage(lane: Lane, path: string) {
  browser ??= await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const until = async (label: string, check: () => Promise<boolean>, timeout = 60_000) => {
    try {
      await expect.poll(check, { timeout, interval: 100 }).toBe(true);
    } catch (error) {
      const body = await page.evaluate(() => document.body.outerHTML).catch(String);
      throw new Error(`${label}: ${JSON.stringify(errors)}\n${body}`, { cause: error });
    }
  };
  const goto = async (to: string) => {
    await page.goto(new URL(to, lane.runtime.browserUrl).href);
    await until("the application mounts", () =>
      page.evaluate(
        () => document.querySelector("div[data-project-application]:not([inert])") !== null,
      ),
    );
  };
  const opened = { page, context, errors, until, goto };
  try {
    await goto(path);
  } catch (error) {
    await context.close();
    throw error;
  }
  return opened;
}
type Opened = Awaited<ReturnType<typeof openPage>>;

/** Runs `body` on a fresh page at `path`, expects no page errors, and closes the context. */
async function onPage(lane: Lane, path: string, body: (on: Opened) => Promise<void>) {
  const on = await openPage(lane, path);
  try {
    await body(on);
    expect(on.errors).toEqual([]);
  } finally {
    await on.context.close();
  }
}

/** Count of `selector` matches. */
const count = (on: Opened, selector: string) => on.page.locator(selector).count();

/**
 * The application's HTML, normalised. Rules, fixed for every stage of the plan:
 *
 * - Content: the `innerHTML` of `div[data-project-application]` (the mount's own attributes carry
 *   the running release), then the `outerHTML` of every other element child of `<body>`, in
 *   document order, but `<script>`, `<template>` and the Helm panel (`aside[data-helm-shell]`), all
 *   the shell's: they hold the open dialogs, menus and popovers (Kobalte portals), each after a
 *   `<!-- portal -->` line.
 * - Element ids: every whitespace-separated token of an `id`, `for`, `headers`, `list`, `form`,
 *   `aria-labelledby`, `aria-describedby`, `aria-controls`, `aria-owns`, `aria-activedescendant`,
 *   `aria-errormessage` or `aria-details` value is a generated id. Each such token, wherever it
 *   occurs as a whole token in any attribute value (also after a leading `#`), becomes `id-N`, N
 *   counting distinct ids in order of first occurrence (document order, attributes in order). Any
 *   attribute, not only those: Kobalte also writes its generated ids to `name`, `data-key` and
 *   `href="#…"`.
 * - Record ids: every record id the project holds, wherever it occurs in an attribute value or in
 *   text, becomes `record-N`, N its place in seed order (people first, then tasks), so a reference
 *   to another record or a reordered list changes the file.
 * - Measured layout: in the `style` of a popper positioner (`data-popper-positioner`, the wrapper
 *   Kobalte places at the trigger), every pixel length becomes `?px`; it depends on the fonts.
 * - Inline svg namespace: an `xmlns="http://www.w3.org/2000/svg"` attribute on an `<svg>` is
 *   dropped. In an HTML document an inline svg's `xmlns` has no effect; interpreted modules print
 *   it and compiled composites do not.
 * - Everything else is byte-exact (classes, attribute order, other styles, text). A newline in a
 *   text node is written `\n`; then a newline is inserted between a `>` and the `<` that follows
 *   it, so diffs read one tag per line and a whitespace text node stays visible.
 */
async function snapshot(on: Opened): Promise<string> {
  const parts = await on.page.evaluate((records: readonly string[]) => {
    const ID_ATTRIBUTES = new Set([
      "id",
      "for",
      "headers",
      "list",
      "form",
      "aria-labelledby",
      "aria-describedby",
      "aria-controls",
      "aria-owns",
      "aria-activedescendant",
      "aria-errormessage",
      "aria-details",
    ]);
    const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
    const mount = document.querySelector("div[data-project-application]")!;
    const portals = [...document.body.children].filter(
      (node) =>
        node !== mount &&
        node.tagName !== "SCRIPT" &&
        node.tagName !== "TEMPLATE" &&
        !node.hasAttribute("data-helm-shell"),
    );
    const roots = [mount, ...portals].map((node) => node.cloneNode(true) as Element);
    const all = (root: Element) => [root, ...root.querySelectorAll("*")];
    const ids = new Set<string>();
    for (const root of roots)
      for (const element of all(root))
        for (const attribute of element.attributes)
          if (ID_ATTRIBUTES.has(attribute.name))
            for (const token of attribute.value.split(/\s+/u)) if (token !== "") ids.add(token);
    const idOrdinals = new Map<string, string>();
    const recordPattern =
      records.length === 0
        ? undefined
        : new RegExp(
            records.map((id) => id.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("|"),
            "gu",
          );
    const records_ = (text: string) =>
      recordPattern === undefined
        ? text
        : text.replace(recordPattern, (id) => `record-${records.indexOf(id) + 1}`);
    const tokens = (value: string) =>
      value
        .split(/(\s+)/u)
        .map((token) => {
          const hash = token.startsWith("#") ? "#" : "";
          const bare = token.slice(hash.length);
          if (!ids.has(bare)) return token;
          if (!idOrdinals.has(bare)) idOrdinals.set(bare, `id-${idOrdinals.size + 1}`);
          return hash + idOrdinals.get(bare)!;
        })
        .join("");
    return roots.map((root) => {
      const walker = document.createTreeWalker(
        root,
        NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
      );
      for (let node: Node | null = walker.currentNode; node !== null; node = walker.nextNode()) {
        if (node.nodeType === Node.TEXT_NODE) {
          node.nodeValue = records_(node.nodeValue ?? "").replace(/\n/gu, "\\n");
          continue;
        }
        const element = node as Element;
        for (const attribute of [...element.attributes])
          attribute.value = records_(tokens(attribute.value));
        const style = element.getAttribute("style");
        if (element.hasAttribute("data-popper-positioner") && style !== null)
          element.setAttribute("style", style.replace(/-?[\d.]+px/gu, "?px"));
        if (element.localName === "svg" && element.getAttribute("xmlns") === SVG_NAMESPACE)
          element.removeAttribute("xmlns");
      }
      return root === roots[0] ? root.innerHTML : root.outerHTML;
    });
  }, recordIds);
  return `${parts.join("\n<!-- portal -->\n").replace(/></gu, ">\n<")}\n`;
}

/**
 * Loading markup: a busy region, the `LoadingState` skeleton, the relationship filter chip's and the
 * form select's loading stand-ins. Only a snapshot of a loading state may hold it.
 */
const LOADING = /aria-busy="true"|data-slot="loading-state"|Loading options\.\.\.|Loading…/u;

/**
 * The snapshot once two taken two animation frames apart are equal and hold no loading markup, or,
 * for a `loading` snapshot, do hold it.
 */
async function settled(on: Opened, label: string, loading = false): Promise<string> {
  let previous = "";
  let current = "";
  await on.until(`${label}: the page settles`, async () => {
    previous = current;
    await on.page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    current = await snapshot(on);
    return current === previous && LOADING.test(current) === loading;
  });
  return current;
}

/** Compares the settled page with `fixtures/crud-composites/<name>.html`, or writes it when recording. */
async function parity(on: Opened, name: string, loading = false) {
  const actual = await settled(on, name, loading);
  const file = join(FIXTURES, `${name}.html`);
  if (RECORD) {
    await mkdir(FIXTURES, { recursive: true });
    await writeFile(file, actual);
    return;
  }
  const stored = await readFile(file, "utf8");
  if (actual === stored) return;
  const want = stored.split("\n");
  const got = actual.split("\n");
  let line = 0;
  while (want[line] === got[line]) line += 1;
  const excerpt = (lines: string[]) => lines.slice(Math.max(0, line - 3), line + 4).join("\n");
  expect.fail(
    `${name}: the rendered HTML differs from ${file} at line ${line + 1}` +
      `\n--- stored\n${excerpt(want)}\n+++ rendered\n${excerpt(got)}` +
      `\nA declared change records the files again with KARST_RECORD_CRUD_PARITY=1.`,
  );
}

/**
 * Holds every data request (`/_server/data/…`) the page sends until `release`, so a loading state
 * stays on screen.
 */
async function holdData(on: Opened) {
  const PATTERN = "**/_server/data/**";
  const held: Route[] = [];
  await on.page.route(PATTERN, (route) => {
    held.push(route);
  });
  return {
    held,
    release: async () => {
      // Unrouting lets requests held after these through.
      for (const route of held.splice(0)) await route.continue();
      await on.page.unroute(PATTERN);
    },
  };
}

const ROW_MENU = "main tbody [data-slot=action-menu] > button";
const DIALOG_FORM = "[role=dialog] form";
const ASSIGNEE = `${DIALOG_FORM} button[aria-label="Assignee"]`;

/** The task list page's New button opens the create dialog. */
async function openCreate(on: Opened) {
  await on.until("the New button", async () => (await count(on, 'main button:text-is("New")')) > 0);
  await on.page.locator('main button:text-is("New")').first().click();
  await on.until("the create dialog opens", async () => (await count(on, DIALOG_FORM)) === 1);
}

/** The dialog form's Assignee select has its options: no busy field, and its trigger. */
async function assigneesLoaded(on: Opened) {
  return (
    (await count(on, `${DIALOG_FORM} [aria-busy="true"]`)) === 0 &&
    (await count(on, ASSIGNEE)) === 1
  );
}

/** The dialog form has loaded the task "Draft the plan", assigned to Ada Lovelace. */
async function draftLoaded(on: Opened) {
  return (
    (await count(on, DIALOG_FORM)) === 1 &&
    (await assigneesLoaded(on)) &&
    (await on.page.locator(DIALOG_FORM).getByLabel("Title", { exact: true }).inputValue()) ===
      "Draft the plan" &&
    (await on.page.locator(ASSIGNEE).textContent())?.includes("Ada Lovelace") === true
  );
}

/** The list page with `rows` table rows. */
async function listWith(on: Opened, rows: number) {
  await on.until(
    `the list shows ${rows} rows`,
    async () => (await count(on, 'main tbody tr:has(a[href^="/tasks/"])')) === rows,
  );
}

/** The task record page shows "Draft the plan". */
async function recordShown(on: Opened) {
  await on.until(
    "the record page shows the task",
    async () => (await on.page.locator("main h1").textContent()) === "Draft the plan",
  );
}

describe("CRUD templates in the browser", () => {
  it("parity: an empty task list", async () => {
    const { lane } = await stack();
    await onPage(lane, "/tasks", async (on) => {
      await on.until(
        "the empty state shows",
        async () => (await count(on, 'main :text("No records yet.")')) === 1,
      );
      await parity(on, "list-empty");
    });
  }, 600_000);

  it("parity: the task list with three rows, its row menu, create and edit dialogs, and a filter that matches nothing", async () => {
    const { lane, people } = await stack();
    await seed(lane, "task", [
      { title: "Draft the plan", status: "todo", priority: "high", assigneeId: people[0] },
      { title: "Review the design", status: "doing", priority: "normal", assigneeId: people[1] },
      { title: "Write the tests", status: "todo", priority: "low" },
    ]);
    await onPage(lane, "/tasks", async (on) => {
      await listWith(on, 3);
      await parity(on, "list-rows");

      await on.page.locator(ROW_MENU).first().click();
      await on.until("the row menu opens", async () => (await count(on, "[role=menuitem]")) === 3);
      await parity(on, "list-row-menu");

      await on.goto("/tasks");
      await listWith(on, 3);
      await openCreate(on);
      await on.until("the create dialog loads its assignees", () => assigneesLoaded(on));
      await parity(on, "list-create-dialog");

      await on.page.locator(ASSIGNEE).click();
      await on.until("the Assignee options open", async () =>
        (await on.page.locator("[role=listbox] [role=option]").allTextContents()).some((text) =>
          text.includes("Linus Torvalds"),
        ),
      );
      await parity(on, "list-create-assignee-options");

      await on.goto("/tasks");
      await listWith(on, 3);
      await on.page.locator(ROW_MENU).first().click();
      await on.page.locator("[role=menuitem]", { hasText: "Edit" }).click();
      await on.until("the edit dialog loads the row", () => draftLoaded(on));
      await parity(on, "list-edit-dialog");

      await on.goto("/tasks");
      await listWith(on, 3);
      await on.page
        .locator('[role=group][aria-label="Status"] button', { hasText: "done" })
        .click();
      await on.until(
        "the filter leaves no rows",
        async () => (await count(on, 'main :text("No matches.")')) === 1,
      );
      await parity(on, "list-filter-no-match");
    });
  }, 600_000);

  it("the task list keeps its filter and search in the URL: a reload, Back and Forward, and a link show them", async () => {
    const { lane } = await stack();
    await onPage(lane, "/tasks", async (on) => {
      await listWith(on, 3);
      const status = (value: string) =>
        on.page.locator('[role=group][aria-label="Status"] button', { hasText: value });
      const pressed = async (value: string) =>
        (await status(value).getAttribute("data-pressed")) !== null;
      const noMatches = async () => (await count(on, 'main :text("No matches.")')) === 1;
      await status("done").click();
      await on.until("the pick is in the URL", async () =>
        on.page.url().endsWith("/tasks?status=done"),
      );
      await on.until("the pick leaves no rows", noMatches);
      await on.page.reload();
      await on.until(
        "the reload keeps the pick",
        async () => (await noMatches()) && pressed("done"),
      );
      await on.page.goBack();
      await listWith(on, 3);
      await on.until("Back shows nothing picked", async () => !(await pressed("done")));
      await on.page.goForward();
      await on.until("Forward picks again", async () => (await noMatches()) && pressed("done"));
      // A link's unknown value is ignored; its search shows in the box and filters the rows.
      await on.goto("/tasks?status=todo&status=lost&q=Draft");
      await listWith(on, 1);
      expect(await pressed("todo")).toBe(true);
      expect(await on.page.locator('main input[type="search"]').inputValue()).toBe("Draft");
      await on.page.locator('main input[type="search"]').fill("Write");
      await on.until("the search is in the URL", async () =>
        on.page.url().endsWith("/tasks?status=todo&status=lost&q=Write"),
      );
      await listWith(on, 1);
    });
  }, 600_000);

  it("parity: a task's record page, its menu, delete confirmation and edit dialog", async () => {
    const { lane } = await stack();
    await onPage(lane, "/tasks", async (on) => {
      await listWith(on, 3);
      const href = (await on.page.locator("main tbody a").first().getAttribute("href"))!;
      await on.goto(href);
      await recordShown(on);
      await parity(on, "record");

      await on.page.locator("main [data-slot=action-menu] > button").click();
      await on.until(
        "the record menu opens",
        async () => (await count(on, "[role=menuitem]")) === 1,
      );
      await parity(on, "record-menu");

      await on.page.locator("[role=menuitem]", { hasText: "Delete" }).click();
      await on.until(
        "the confirmation opens",
        async () => (await count(on, "[role=alertdialog]")) === 1,
      );
      await parity(on, "record-delete-confirm");

      await on.goto(href);
      await recordShown(on);
      await on.page.locator('main button:text-is("Edit")').click();
      await on.until("the edit dialog loads the task", () => draftLoaded(on));
      await parity(on, "record-edit-dialog");
    });
  }, 600_000);

  it("parity: the record page and the list while their data loads", async () => {
    const { lane } = await stack();
    await onPage(lane, "/tasks", async (on) => {
      await listWith(on, 3);
      const href = (await on.page.locator("main tbody a").first().getAttribute("href"))!;
      for (const [to, name] of [
        [href, "record-loading"],
        ["/tasks", "list-loading"],
      ] as const) {
        const data = await holdData(on);
        await on.goto(to);
        await on.until(`${name}: a data request is held`, async () => data.held.length > 0);
        await parity(on, name, true);
        await data.release();
        if (name === "record-loading") await recordShown(on);
        else await listWith(on, 3);
      }
    });
  }, 600_000);

  // `RecordDetailView` renders `<Title>`, which registers with the head registry of the page's one
  // `@solidjs/web` (this file's catalog bundles `@solidjs/meta`, a release keeps it external; both
  // keep Solid external). The `empty` starter records no app name, so its entry's `<Title>` falls
  // back to Karst until the read answers, then the record's label alone.
  it("the record page's document title is the record's label once its read answers", async () => {
    const { lane } = await stack();
    await onPage(lane, "/tasks", async (on) => {
      await listWith(on, 3);
      const href = (await on.page.locator("main tbody a").first().getAttribute("href"))!;
      const data = await holdData(on);
      await on.goto(href);
      await on.until("a data request is held", async () => data.held.length > 0);
      await settled(on, "the record page loads", true);
      expect(await on.page.title(), "before the read answers").toBe("Karst");
      await data.release();
      await recordShown(on);
      await on.until(
        "the document title is the record's label",
        async () => (await on.page.title()) === "Draft the plan",
      );
    });
  }, 600_000);

  it("parity: the second area's task list as cards, then with the fills the recipe leaves out", async () => {
    const { lane, boardList } = await stack();
    await onPage(lane, "/board", async (on) => {
      await on.until(
        "the board shows three cards",
        async () => (await count(on, "main [data-row-id]")) === 3,
      );
      await parity(on, "list-cards");

      // Grouped by status, priority as each card's description with two badge tones, plain-text
      // titles, an empty text and a toolbar action.
      await updateList(lane, boardList, {
        detailField: { kind: "field-path", path: ["priority"] },
        groupField: { kind: "field-path", path: ["status"] },
        groupOrder: literal(["todo", "doing", "done"]),
        tones: literal([
          { key: "priority", value: "high", tone: "error" },
          { key: "priority", value: "low", tone: "secondary" },
        ]),
        titleLinks: literal(false),
        emptyText: literal("Nothing on the board."),
        toolbarActions: {
          kind: "child-list",
          items: [{ key: "c:export", template: { library: "ExportCsvAction" }, fills: {} }],
        },
      });
      await on.goto("/board");
      await on.until(
        "the board shows unlinked cards",
        async () =>
          (await count(on, "main [data-row-id]")) === 3 &&
          (await count(on, 'main a[href^="/board/"]')) === 0,
      );
      await parity(on, "list-variant");

      await updateList(lane, boardList, {
        where: literal({ title: { equals: "No such task" } }),
      });
      await on.goto("/board");
      await on.until(
        "the fixed filter leaves no cards",
        async () => (await count(on, 'main :text("No matches.")')) === 1,
      );
      await parity(on, "list-variant-empty");
    });
  }, 600_000);

  it("parity: the CRUD blueprint's list and record pages, then the record page with a related list", async () => {
    const { lane, people, personDetail } = await stack();
    await onPage(lane, "/people", async (on) => {
      await on.until(
        "the people list shows three rows",
        async () => (await count(on, 'main tbody tr:has(a[href^="/people/"])')) === 3,
      );
      await parity(on, "people-list");
      // A full load highlights the current link. Solid Router writes its own `data-active` on every
      // link it manages; the sidebar's highlight reads `data-current`, which the router leaves alone.
      const current = on.page.locator('a[data-sidebar="menu-button"][aria-current="page"]');
      expect(await current.textContent()).toBe("People");
      expect(await current.getAttribute("data-current")).toBe("true");
      expect(await current.evaluate((link) => getComputedStyle(link).backgroundColor)).not.toBe(
        "rgba(0, 0, 0, 0)",
      );

      const person = `/people/${people[0]}`;
      const shown = () =>
        on.until(
          "the record page shows the person",
          async () => (await on.page.locator("main h1").textContent()) === "Ada Lovelace",
        );
      await on.goto(person);
      await shown();
      await parity(on, "people-record");

      await updateChild(lane, personDetail, "detail", "RecordDetail", {
        sections: {
          kind: "child-list",
          items: [
            {
              key: "c:tasks",
              template: { library: "RelatedRecordList" },
              fills: {
                relatedCollection: literal("task"),
                parentField: { kind: "field-path", path: ["assigneeId"] },
                id: scope("id"),
                title: literal("Tasks"),
              },
            },
          ],
        },
      });
      await on.goto(person);
      await shown();
      await on.until(
        "the section lists Ada's task",
        async () => (await count(on, 'main :text("Draft the plan")')) === 1,
      );
      await parity(on, "record-sections");
    });
  }, 600_000);

  /**
   * An open task record page across an `instance.update` of its `RecordDetail` child's `fields`
   * (the detail list then shows Task and Status only), with the head's Edit dialog open and an
   * unsent title typed. `form`, `head` and `details` say whether the dialog's form, the `<h1>` and
   * the detail list's `<dl>` are still the nodes they were before the update; `fields` is the
   * detail list's labels, so it shows the change applied. Pinned both ways as in the list case:
   * `RECORD_BASE_KEEPS` `true` must equal `RECORD_STATE`, `false` its `RECORD_BASE_LOST` value.
   *
   * kept on base: the document, the dialog, its form element, its typed title and the detail list
   * element. The base created the head's `<h1>` again; since `RecordDetailView` (S2) it is kept.
   */
  const RECORD_BASE_KEEPS = {
    document: true,
    editDialog: true,
    draft: true,
    form: true,
    head: true,
    details: true,
  };
  const RECORD_BASE_LOST: Partial<Record<keyof typeof RECORD_BASE_KEEPS, unknown>> = {};

  it("in place: an open record page with its Edit dialog across an update of its fields", async () => {
    const { lane, taskDetail } = await stack();
    await onPage(lane, "/tasks", async (on) => {
      await listWith(on, 3);
      await on.goto((await on.page.locator("main tbody a").first().getAttribute("href"))!);
      await recordShown(on);
      const MARKED = { form: DIALOG_FORM, head: "main h1", details: "main dl" };
      const draft = on.page.locator(DIALOG_FORM).getByLabel("Title", { exact: true });
      const labels = () => on.page.locator("main dl dt").allTextContents();
      await on.page.locator('main button:text-is("Edit")').click();
      await on.until("the edit dialog loads the task", () => draftLoaded(on));
      await draft.fill("Unsent title");
      await on.page.evaluate((marked) => {
        (globalThis as { __kept?: boolean }).__kept = true;
        for (const [name, selector] of Object.entries(marked))
          (document.querySelector(selector) as { __kept?: string }).__kept = name;
      }, MARKED);
      const observe = async () => ({
        ...(await on.page.evaluate(
          (marked) => ({
            document: (globalThis as { __kept?: boolean }).__kept === true,
            editDialog: document.querySelector("[role=dialog] form") !== null,
            ...(Object.fromEntries(
              Object.entries(marked).map(([name, selector]) => [
                name,
                (document.querySelector(selector) as { __kept?: string } | null)?.__kept === name,
              ]),
            ) as Record<keyof typeof MARKED, boolean>),
            diagnostics: [...document.querySelectorAll("output[data-project-diagnostic]")].map(
              (node) => node.textContent,
            ),
          }),
          MARKED,
        )),
        draft: (await draft.count()) === 1 ? await draft.inputValue() : null,
        fields: await labels(),
        title: await on.page.title(),
      });
      const RECORD_STATE = {
        document: true,
        editDialog: true,
        draft: "Unsent title",
        form: true,
        head: true,
        details: true,
        diagnostics: [],
        // The adopted `RecordDetailView`'s `<Title>`, not a base observation.
        title: "Draft the plan",
      };
      const before = await observe();
      expect(before, "the state before the update").toEqual({
        ...RECORD_STATE,
        fields: before.fields,
      });
      expect(before.fields).not.toEqual(["Task", "Status"]);
      await on.page.evaluate(() =>
        document.addEventListener("host:application-change", (event) => {
          const detail = (event as CustomEvent<{ phase: string; committed?: boolean }>).detail;
          const counted = globalThis as { __committed?: number };
          if (detail.phase === "end" && detail.committed === true)
            counted.__committed = (counted.__committed ?? 0) + 1;
        }),
      );
      await updateChild(lane, taskDetail, "detail", "RecordDetail", {
        fields: literal([
          { key: "title", header: "Task" },
          { key: "status", header: "Status" },
        ]),
      });
      await on.until(
        "the page commits the fields update",
        async () =>
          (await on.page.evaluate(() => (globalThis as { __committed?: number }).__committed)) !==
          undefined,
      );
      await on.until(
        "the detail list shows the new fields",
        async () => (await labels()).join() === "Task,Status",
      );
      await settled(on, "the fields update");
      const seen = await observe();
      process.stdout.write(`crud-composites record in place: ${JSON.stringify(seen)}\n`);
      for (const [key, kept] of Object.entries(RECORD_BASE_KEEPS) as [
        keyof typeof RECORD_STATE,
        boolean,
      ][])
        expect
          .soft(seen[key], `the fields update ${kept ? "keeps" : "loses"} ${key}`)
          .toEqual(
            kept ? RECORD_STATE[key] : RECORD_BASE_LOST[key as keyof typeof RECORD_BASE_LOST],
          );
      expect.soft(seen.diagnostics, "the fields update: shell diagnostics").toEqual([]);
      expect
        .soft(seen.title, "the fields update keeps the document title")
        .toBe(RECORD_STATE.title);
      expect(seen.fields).toEqual(["Task", "Status"]);
    });
  }, 600_000);

  /**
   * An open task list across two `instance.update`s of its `RecordList` child: `emptyText`, then
   * the Edit row action's `label`. Before each, the list is brought to one state: the Status filter
   * at "done", the search "Sprint", the title column sorted descending, page 2 of 3, one row
   * selected, and the create dialog open with a typed title. Each update is judged against that
   * state, so one update's loss does not show as the next one's. The page takes each update in
   * place (its document stays). The shell publishes no state-reset row (KST_CLIENT_STATE_RESET) for a project
   * page, only for a program's mount, so the case records what the viewer sees; `table` and `form`
   * say whether the table and the create form are still the nodes they were before the update.
   *
   * Every observation is pinned both ways: a key in `BASE_KEEPS` with `true` must equal `STATE`; a
   * `false` one must equal its `BASE_LOST` value, what the base shows instead. The rows tell the
   * four outcomes of page and search apart (done tasks, by title descending: Wrap-up notes, Sprint
   * 5 to 1; the search adds Sprint 6 without the filter): both kept, Sprint 3 and 2; only the page,
   * Sprint 4 and 3; only the search, Sprint 5 and 4; neither, Wrap-up notes and Sprint 5. The filter
   * counts as kept only with its pill pressed and applied: 6 rows match it alone, 10 none.
   *
   * kept on base, both updates: the document, the filter, the sort, the selection (one row), the
   * create dialog, its form element and its typed title. The base lost the search text, the page
   * (back to page 1), so the rows shown and how many match, and created the table element again;
   * since `RecordListView` (S3.2) all of them are kept.
   *
   * A later stage keeps at least what the base keeps: it flips one `false` below to `true` for each
   * observation it starts to keep, and drops its `BASE_LOST` entry.
   */
  const BASE_KEEPS = {
    document: true,
    filter: true,
    search: true,
    sort: true,
    page: true,
    matches: true,
    selection: true,
    createDialog: true,
    draft: true,
    rows: true,
    table: true,
    form: true,
  };
  const BASE_LOST: Partial<Record<keyof typeof BASE_KEEPS, unknown>> = {};
  const KEPT = { emptyText: BASE_KEEPS, label: BASE_KEEPS };

  it("in place: an open list across an update of its empty text and of a row action's label", async () => {
    const { lane, tasksList } = await stack();
    const recorded = (await call(lane, "template_instance_read", { id: tasksList.id })).instance
      .record.fills.list.fills;
    const [edit, remove] = recorded.rowActions.items as { key: string }[];
    const update = (fills: Record<string, unknown>) => updateList(lane, tasksList, fills);
    await update({ pageSize: literal(2) });
    // The filter alone also matches Wrap-up notes, the search alone also Sprint 6.
    await seed(lane, "task", [
      ...[1, 2, 3, 4, 5].map((index) => ({ title: `Sprint ${index}`, status: "done" })),
      { title: "Sprint 6", status: "todo" },
      { title: "Wrap-up notes", status: "done" },
    ]);

    await onPage(lane, "/tasks", async (on) => {
      const draft = on.page.locator(DIALOG_FORM).getByLabel("Title", { exact: true });
      const BULK = "main [data-slot=data-table-bulk-bar]";
      const PILL = '[role=group][aria-label="Status"] button';
      const SEARCH = 'input[aria-label="Search tasks"]';
      /** The table and the create form are marked; `observe` says which are the same nodes. */
      const MARKED = { table: "main table", form: DIALOG_FORM };
      const STATE = {
        document: true,
        filter: ["done"],
        search: "Sprint",
        sort: ["Title descending"],
        page: "3–4",
        matches: "5",
        selection: "1 selected",
        createDialog: true,
        rows: ["Sprint 3", "Sprint 2"],
        table: true,
        form: true,
        diagnostics: [],
        draft: "Unsent draft",
      };
      /** A click in the page: the open modal dialog takes pointer input. */
      const press = (selector: string, text?: string) =>
        on.page.evaluate(
          ([target, label]) =>
            [...document.querySelectorAll<HTMLElement>(target)]
              .find((node) => label === undefined || node.textContent?.trim() === label)!
              .click(),
          [selector, text] as const,
        );
      const visible = () =>
        on.page.evaluate(() => {
          const text = (node: Element | null) => node?.textContent?.trim() ?? null;
          const page = text(document.querySelector("main [data-slot=data-table-page]"));
          return {
            sort: [...document.querySelectorAll("main th[aria-sort]")]
              .filter((cell) => cell.getAttribute("aria-sort") !== "none")
              .map((cell) => `${text(cell)} ${cell.getAttribute("aria-sort")}`),
            // "3–4 of 5": the page's rows, then how many rows the filter and the search match.
            page: page?.split(" of ")[0] ?? null,
            matches: page?.split(" of ")[1] ?? null,
            selection: text(document.querySelector("main [data-slot=data-table-bulk-bar] span")),
            rows: [...document.querySelectorAll('main tbody tr a[href^="/tasks/"]')].map(text),
          };
        });
      /** The toolbar's filter and search, which show only while no row is selected. */
      const toolbar = () =>
        on.page.evaluate(
          ([pill, search]) => ({
            filter: [...document.querySelectorAll(`${pill}[aria-pressed="true"]`)].map((node) =>
              node.textContent?.trim(),
            ),
            search: document.querySelector<HTMLInputElement>(search)?.value ?? null,
          }),
          [PILL, SEARCH] as const,
        );
      const clearSelection = async () => {
        if ((await count(on, BULK)) === 0) return;
        await press(`${BULK} button`, "Clear");
        await on.until("the selection clears", async () => (await count(on, BULK)) === 0);
      };
      const selectFirstRow = async () => {
        await press("main tbody tr:first-child input[type=checkbox]");
        await on.until(
          "one row is selected",
          async () => (await visible()).selection === "1 selected",
        );
      };
      const observe = async () => {
        const marks = await on.page.evaluate(
          (marked) =>
            Object.fromEntries(
              Object.entries(marked).map(([name, selector]) => [
                name,
                (document.querySelector(selector) as { __kept?: string } | null)?.__kept === name,
              ]),
            ) as Record<keyof typeof MARKED, boolean>,
          MARKED,
        );
        const seen = {
          ...(await on.page.evaluate(() => ({
            document: (globalThis as { __kept?: boolean }).__kept === true,
            createDialog: document.querySelector("[role=dialog] form") !== null,
            diagnostics: [...document.querySelectorAll("output[data-project-diagnostic]")].map(
              (node) => node.textContent,
            ),
          }))),
          ...marks,
          ...(await visible()),
          draft: (await draft.count()) === 1 ? await draft.inputValue() : null,
        };
        // Read the toolbar after the bulk bar's Clear, then select the page's first row again.
        const selected = seen.selection !== null;
        await clearSelection();
        const bar = await toolbar();
        if (selected) await selectFirstRow();
        return { ...seen, ...bar };
      };
      let snapshots = true;
      /** Brings the list to `STATE` from wherever an update left it, and marks its elements. */
      const prepare = async () => {
        await clearSelection();
        if ((await toolbar()).filter.join() !== "done") await press(PILL, "done");
        await on.until(
          "the filter is at done",
          async () => (await toolbar()).filter.join() === "done",
        );
        await on.page.evaluate((search) => {
          const input = document.querySelector<HTMLInputElement>(search)!;
          if (input.value === "Sprint") return;
          input.value = "Sprint";
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }, SEARCH);
        await on.until("five rows match", async () => (await visible()).matches === "5");
        if ((await visible()).sort.join() !== "Title descending")
          await press("main thead button", "Title");
        await on.until(
          "the title column sorts descending",
          async () => (await visible()).sort.join() === "Title descending",
        );
        if ((await visible()).page !== "3–4") await press('main button[aria-label="Next page"]');
        await on.until("page 2 shows", async () => (await visible()).page === "3–4");
        // The selection bar replaces the search box and the filters: one file without, one with.
        if (snapshots) await parity(on, "list-prepared");
        await selectFirstRow();
        if (snapshots) await parity(on, "list-selected");
        snapshots = false;
        if ((await draft.count()) === 0) {
          await openCreate(on);
          await draft.fill("Unsent draft");
        }
        await on.page.evaluate((marked) => {
          (globalThis as { __kept?: boolean }).__kept = true;
          for (const [name, selector] of Object.entries(marked))
            (document.querySelector(selector) as { __kept?: string }).__kept = name;
        }, MARKED);
        expect(await observe(), "the state before an update").toEqual(STATE);
      };
      // The shell's document event for each committed change of the application's DOM.
      await on.page.evaluate(() =>
        document.addEventListener("host:application-change", (event) => {
          const detail = (event as CustomEvent<{ phase: string; committed?: boolean }>).detail;
          const counted = globalThis as { __committed?: number };
          if (detail.phase === "end" && detail.committed === true)
            counted.__committed = (counted.__committed ?? 0) + 1;
        }),
      );
      const committed = () =>
        on.page.evaluate(() => (globalThis as { __committed?: number }).__committed ?? 0);
      await on.until("the list shows rows", async () => (await visible()).rows.length === 2);

      const across = async (name: keyof typeof KEPT, fills: Record<string, unknown>) => {
        await prepare();
        const changes = await committed();
        await update(fills);
        await on.until(
          `the page commits the ${name} update`,
          async () => (await committed()) > changes,
        );
        await settled(on, `the ${name} update`);
        const seen = await observe();
        for (const [key, kept] of Object.entries(KEPT[name]) as [keyof typeof STATE, boolean][])
          expect
            .soft(seen[key], `the ${name} update ${kept ? "keeps" : "loses"} ${key}`)
            .toEqual(kept ? STATE[key] : BASE_LOST[key as keyof typeof BASE_LOST]);
        expect.soft(seen.diagnostics, `the ${name} update: shell diagnostics`).toEqual([]);
        process.stdout.write(`crud-composites in place, ${name}: ${JSON.stringify(seen)}\n`);
      };
      await across("emptyText", { emptyText: literal("Nothing planned yet.") });
      await across("label", {
        rowActions: {
          kind: "child-list",
          items: [
            {
              key: edit!.key,
              template: { library: "EditRecordAction" },
              fills: { label: literal("Change") },
            },
            { key: remove!.key, template: { library: "RemoveRecordAction" }, fills: {} },
          ],
        },
      });

      // The new label shows in the row menu.
      await on.page.keyboard.press("Escape");
      await on.until("no dialog is open", async () => (await count(on, "[role=dialog]")) === 0);
      await on.page.locator(ROW_MENU).first().click();
      await on.until(
        "the row menu shows the new label",
        async () =>
          (await on.page.locator("[role=menuitem]").allTextContents()).join("|") ===
          "Change|Delete",
      );

      // A new page size shows on the open page: the table is made again, three rows a page.
      await on.page.keyboard.press("Escape");
      const changes = await committed();
      await update({ pageSize: literal(3) });
      await on.until(
        "the page commits the pageSize update",
        async () => (await committed()) > changes,
      );
      await on.until(
        "the table shows three rows a page",
        async () => (await visible()).page === "1–3",
      );
    });
  }, 600_000);

  /**
   * After every case but the copy, so its rows change no earlier count and it measures the
   * generated page. The task list goes back to 10 rows a page. Five cold navigations, each in a
   * fresh context, to the task list holding 200 rows (the first page shows 10). Rows painted: `performance.now()` (from navigation start) in the first animation frame
   * after the one in which the page's last row is present. Script time: the change of CDP
   * `Performance.getMetrics` `ScriptDuration` (the page's main thread) from before the navigation
   * to the moment that frame reports its time to the test through a page binding. Writes
   * `crud-composites-render.json` to `KARST_MEASUREMENT_DIR` (default: the temporary directory),
   * with `/proc/loadavg` before and after.
   */
  it.runIf(MEASURE)(
    "measure: a cold navigation to the task list with 200 rows",
    async () => {
      const { lane, tasksList } = await stack();
      await updateList(lane, tasksList, { pageSize: literal(10) });
      const held = (await call(lane, "data_count", { collection: "task" })).count as number;
      await seed(
        lane,
        "task",
        Array.from({ length: 200 - held }, (_, index) => ({
          title: `Load ${String(index + 1).padStart(3, "0")}`,
          status: "todo",
        })),
      );
      const loadBefore = (await readFile("/proc/loadavg", "utf8")).trim();
      const samples: { rowsPaintedMs: number; scriptMs: number }[] = [];
      browser ??= await chromium.launch({
        channel: "chrome",
        headless: true,
        args: ["--no-sandbox"],
      });
      for (let run = 0; run < 5; run += 1) {
        const context = await browser.newContext({ viewport: VIEWPORT });
        try {
          const page = await context.newPage();
          const cdp = await context.newCDPSession(page);
          await cdp.send("Performance.enable");
          const script = async () =>
            (await cdp.send("Performance.getMetrics")).metrics.find(
              (metric) => metric.name === "ScriptDuration",
            )!.value;
          let report!: (at: { painted: number; script: number }) => void;
          let fail!: (error: Error) => void;
          const reported = new Promise<{ painted: number; script: number }>((resolve, reject) => {
            report = resolve;
            fail = reject;
          });
          await page.exposeBinding("__rowsPainted", async (_source, painted: number) => {
            report({ painted, script: await script() });
          });
          await page.addInitScript(() => {
            const tick = () => {
              if (document.querySelectorAll('main tbody tr:has(a[href^="/tasks/"])').length < 10) {
                requestAnimationFrame(tick);
                return;
              }
              requestAnimationFrame(() => {
                void (
                  globalThis as unknown as { __rowsPainted: (at: number) => Promise<void> }
                ).__rowsPainted(performance.now());
              });
            };
            requestAnimationFrame(tick);
          });
          const before = await script();
          await page.goto(new URL("/tasks", lane.runtime.browserUrl).href);
          const deadline = setTimeout(() => fail(new Error("no rows painted in 120 s")), 120_000);
          const at = await reported.finally(() => clearTimeout(deadline));
          samples.push({ rowsPaintedMs: at.painted, scriptMs: (at.script - before) * 1000 });
        } finally {
          await context.close();
        }
      }
      const loadAfter = (await readFile("/proc/loadavg", "utf8")).trim();
      const median = (values: number[]) => values.sort((left, right) => left - right)[2]!;
      const result = {
        rows: 200,
        navigations: samples,
        median: {
          rowsPaintedMs: median(samples.map((sample) => sample.rowsPaintedMs)),
          scriptMs: median(samples.map((sample) => sample.scriptMs)),
        },
        loadavg: { before: loadBefore, after: loadAfter },
      };
      const output = join(
        process.env.KARST_MEASUREMENT_DIR ?? tmpdir(),
        "crud-composites-render.json",
      );
      await writeFile(output, `${JSON.stringify(result, null, 2)}\n`);
      process.stdout.write(
        `crud-composites render measure (${output}):\n${JSON.stringify(result)}\n`,
      );
    },
    900_000,
  );

  it("copy: the served RecordListView text, written to the project, edited and imported by the page, renders", async () => {
    const { lane, boardList } = await stack();
    const served = async (name: string) => {
      const result = await call(lane, "get_guidance", {
        topic: "catalog",
        section: `component/${name}/source`,
      });
      expect(result.outcome, JSON.stringify(result)).toBe("served");
      return result.value.text as string;
    };
    // A copy is a project module: RecordDetailView's imports `Title` from `@solidjs/meta`, which
    // the project declares. Both are written; the board list's page imports the edited list copy.
    const CELL = '<div class="flex min-w-40 flex-wrap items-center gap-x-2 gap-y-1">';
    const list = await served("RecordListView");
    expect(list).toContain(CELL);
    const detail = await served("RecordDetailView");
    // A table of linked titles: the board list is cards with plain titles and a fixed filter by now.
    await updateList(lane, boardList, {
      presentation: literal("table"),
      titleLinks: literal(true),
      where: literal({}),
    });
    await seed(lane, "task", [{ title: "Copied cell", status: "todo" }]);
    const page = "src/routes/board/index.tsx";
    const text = (await call(lane, "source_read", { selections: [{ path: page }] })).rows[0]
      .text as string;
    // The page's `karst/catalog` import without RecordListView, wherever the name stands in it.
    const imports = text
      .split("\n")
      .find((line) =>
        /^import \{[^}]*\bRecordListView\b[^}]*\} from "karst\/catalog";$/u.test(line),
      )!;
    const others = imports
      .slice(imports.indexOf("{") + 1, imports.indexOf("}"))
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name !== "" && name !== "RecordListView");
    const add = (path: string, source: string) => [
      `*** Add File: ${path}`,
      ...source
        .trimEnd()
        .split("\n")
        .map((line) => `+${line}`),
    ];
    const written = await call(lane, "apply_patch", {
      target: { kind: "project" },
      patch: [
        "*** Begin Patch",
        ...add("src/catalog/RecordDetailView.tsx", detail),
        ...add(
          "src/catalog/RecordListView.tsx",
          list.replace(CELL, CELL.replace(">", ' data-cell="copy">')),
        ),
        `*** Update File: ${page}`,
        "@@",
        `-${imports}`,
        ...(others.length === 0 ? [] : [`+import { ${others.join(", ")} } from "karst/catalog";`]),
        '+import { RecordListView } from "../../catalog/RecordListView";',
        "*** End Patch",
        "",
      ].join("\n"),
    });
    expect(written.status, JSON.stringify(written)).toBe("saved");
    await waitForServed(lane, written.savedBasis.snapshot.head.seq);
    expect(
      (await call(lane, "template_instance_read", { id: boardList.id })).instance.status,
    ).toMatchObject({ integrity: "diverged" });

    await onPage(lane, "/board", async (on) => {
      const rows = "main tbody tr:has(a[href])";
      await on.until("each row's title is the copy's cell", async () => {
        const shown = await count(on, rows);
        return shown > 0 && (await count(on, "main tbody td [data-cell=copy] a[href]")) === shown;
      });
    });
  }, 600_000);

  it("New on a person's related task list creates a task assigned to that person, over a submitted assignee", async () => {
    const { lane, people, personDetail } = await stack();
    await updateChild(lane, personDetail, "detail", "RecordDetail", {
      sections: {
        kind: "child-list",
        items: [
          {
            key: "c:tasks",
            template: { library: "RelatedRecordList" },
            fills: {
              relatedCollection: literal("task"),
              parentField: { kind: "field-path", path: ["assigneeId"] },
              id: scope("id"),
              title: literal("Tasks"),
              withCreate: literal(true),
            },
          },
        ],
      },
    });
    const TITLE = "Linked by the page";
    const section = "main section:has(h3:text-is('Tasks'))";
    await onPage(lane, `/people/${people[0]}`, async (on) => {
      // The create call's form data names Grace; the page's parent, Ada, is written last.
      let rewritten = false;
      await on.page.route("**/_server/data/**", async (route) => {
        const request = route.request();
        const args = request.method() === "POST" ? (request.postDataJSON() as unknown) : undefined;
        if (!Array.isArray(args) || (args[1] as { title?: unknown } | undefined)?.title !== TITLE)
          return route.continue();
        rewritten = true;
        await route.continue({
          postData: JSON.stringify([args[0], { ...args[1], assigneeId: people[1] }]),
        });
      });
      await on.until(
        "the section lists Ada's task",
        async () => (await count(on, `${section} :text("Draft the plan")`)) === 1,
      );
      await on.page.locator(`${section} button:text-is("New")`).click();
      await on.until("the create dialog opens", async () => (await count(on, DIALOG_FORM)) === 1);
      // The link to the person is set from the page: the form has no Assignee select.
      expect(await count(on, ASSIGNEE)).toBe(0);
      await on.page.locator(DIALOG_FORM).getByLabel("Title", { exact: true }).fill(TITLE);
      await on.page.locator(`${DIALOG_FORM} button:text-is("Create")`).click();
      await on.until("the dialog closes", async () => (await count(on, DIALOG_FORM)) === 0);
      await on.until(
        "the section lists the new task",
        async () => (await count(on, `${section} :text("${TITLE}")`)) === 1,
      );
      expect(rewritten).toBe(true);
    });
    await onPage(lane, `/people/${people[1]}`, async (on) => {
      await on.until(
        "Grace's section has loaded",
        async () =>
          (await count(on, section)) === 1 &&
          (await count(on, `${section} [data-slot=loading-state]`)) === 0,
      );
      expect(await count(on, `${section} :text("${TITLE}")`)).toBe(0);
    });
  }, 600_000);

  // Last, as its pages join the navigation the earlier snapshots hold.
  // At /menu: this project records no starter, so its / is a page of its own.
  it("parity: a CRUD's read-only page, grouped by category, beside its staff page at /admin, then as cards (the cafe-menu brief)", async () => {
    const { lane } = await stack();
    const made = await write(lane, [
      {
        kind: "assembly.create",
        blueprint: "CRUD",
        params: {
          collection: "menuItem",
          fields: [
            { name: "name", type: "text", required: true },
            { name: "category", type: "enum", values: ["coffee", "tea", "pastries", "lunch"] },
            { name: "price", type: "number" },
            { name: "vegan", type: "boolean" },
          ],
          titleField: "name",
          withReadOnlyPage: true,
          groupField: "category",
          readOnlyTitle: "Our menu",
          badges: [{ field: "vegan", label: "Plant-based" }],
        },
        placements: {
          main: { kind: "route", routePath: "/admin" },
          readOnly: { kind: "route", routePath: "/menu" },
        },
      },
    ]);
    await seed(lane, "menuItem", [
      { name: "Oat flat white", category: "coffee", price: 3.8, vegan: true },
      { name: "Banana bread", category: "pastries", price: 3.4, vegan: false },
      { name: "Earl grey", category: "tea", price: 2.6 },
      { name: "Americano", category: "coffee", price: 3.2 },
    ]);
    await onPage(lane, "/menu", async (on) => {
      const items = "main tbody tr:not([data-group])";
      await on.until("the menu shows four items", async () => (await count(on, items)) === 4);
      expect(await on.page.locator("main h1").textContent()).toBe("Our menu");
      expect(await on.page.locator("main tbody tr[data-group]").allTextContents()).toEqual([
        "coffee (2)",
        "tea (1)",
        "pastries (1)",
      ]);
      // Nothing to create, edit or remove, and no link to the staff record page.
      expect(await count(on, "main tbody a, main tbody button, main header button")).toBe(0);
      // The one vegan item shows its badge beside its name.
      expect(
        await on.page.locator("main tbody tr [data-slot=record-badge]").allTextContents(),
      ).toEqual(["Plant-based"]);
      expect(
        await count(on, 'main tbody tr:has-text("Oat flat white") [data-slot=record-badge]'),
      ).toBe(1);
      await parity(on, "read-only-grouped");
      await on.goto("/admin");
      await on.until(
        "the staff page lists the items with their menus",
        async () =>
          (await count(on, 'main tbody tr:has(a[href^="/menu-item/"])')) === 4 &&
          (await count(on, ROW_MENU)) === 4,
      );
      // As cards: the same groups, the badge beside the name, and the price a line on each card;
      // the category heads its group and the badge stands for vegan, so neither is a line.
      await write(lane, [
        {
          kind: "assembly.update",
          id: made.entries[0].assembly.id,
          changes: { params: { readOnlyPresentation: "cards" } },
        },
      ]);
      await on.goto("/menu");
      const cards = "main [data-row-id]";
      await on.until("the menu shows four cards", async () => (await count(on, cards)) === 4);
      expect(await count(on, "main table")).toBe(0);
      expect(await on.page.locator("main section[data-group] h2").allTextContents()).toEqual([
        "coffee (2)",
        "tea (1)",
        "pastries (1)",
      ]);
      expect(
        await on.page.locator(`${cards}:has-text("Oat flat white") dl > div`).allTextContents(),
      ).toEqual(["Price3.8"]);
      expect(await on.page.locator(`${cards} [data-slot=record-badge]`).allTextContents()).toEqual([
        "Plant-based",
      ]);
      expect(await count(on, `${cards} a, ${cards} button, main header button`)).toBe(0);
      await parity(on, "read-only-cards");
    });
  }, 600_000);

  // After the read-only page, as its page joins the navigation too.
  it("parity: a CRUD's board page shows a column per status value with the seed cards; a card moved from its menu updates its row (the kanban brief)", async () => {
    const { lane } = await stack();
    await write(lane, [
      {
        kind: "assembly.create",
        blueprint: "CRUD",
        params: {
          collection: "card",
          fields: [
            { name: "title", type: "text", required: true },
            { name: "assignee", type: "text" },
            {
              name: "status",
              type: "enum",
              values: ["To do", "In progress", "Done"],
              default: "To do",
              required: true,
            },
          ],
          titleField: "title",
          boardField: "status",
          withListPage: false,
          boardTitle: "Marketing board",
          createLabel: "Add card",
        },
        placements: { board: { kind: "route", routePath: "/cards" } },
      },
    ]);
    const [draft] = await seed(lane, "card", [
      { title: "Draft launch email", assignee: "Ana", status: "To do" },
      { title: "Book venue", assignee: "Ben", status: "In progress" },
      { title: "Print flyers", status: "Done" },
    ]);
    const heads = (on: Opened) => on.page.locator("main [data-column] h2").allTextContents();
    const card = `main [data-card="${draft}"]`;
    const inColumn = (column: string) => `main [data-column="${column}"] [data-card="${draft}"]`;
    await onPage(lane, "/cards", async (on) => {
      await on.until(
        "the board shows three cards",
        async () => (await count(on, "main [data-card]")) === 3,
      );
      expect(await on.page.locator("main h1").textContent()).toBe("Marketing board");
      expect(await heads(on)).toEqual(["To do1", "In progress1", "Done1"]);
      expect(await count(on, inColumn("To do"))).toBe(1);
      // The card shows its title and assignee; the status is its column.
      expect(await on.page.locator(`${card} [data-card-handle]`).textContent()).toBe(
        "Draft launch email",
      );
      expect(await on.page.locator(`${card} [data-field]`).allTextContents()).toEqual([
        "AssigneeAna",
      ]);
      // Side by side at the desktop width.
      const tops = await on.page
        .locator("main [data-column]")
        .evaluateAll((columns) => columns.map((column) => column.getBoundingClientRect().top));
      expect(new Set(tops).size).toBe(1);
      await parity(on, "board");
      await on.page.locator(`${card} [data-slot=action-menu] button`).click();
      const items = on.page.getByRole("menuitem");
      await on.until("the card menu is open", async () => (await items.count()) > 0);
      expect((await items.allTextContents()).map((text) => text.trim())).toEqual([
        "Move to In progress",
        "Move to Done",
        "Open",
        "Edit",
        "Delete",
      ]);
      await on.page.getByRole("menuitem", { name: "Move to In progress" }).click();
      await on.until(
        "the card sits in In progress",
        async () => (await count(on, inColumn("In progress"))) === 1,
      );
      expect(await heads(on)).toEqual(["To do0", "In progress2", "Done1"]);
      // The row holds the new status, and a reload shows the card there.
      await on.until("the row's status is In progress", async () => {
        const found = await call(lane, "data_find", {
          collection: "card",
          where: { title: { equals: "Draft launch email" } },
        });
        return found.rows?.[0]?.status === "In progress";
      });
      await on.goto("/cards");
      await on.until(
        "the reloaded board shows the card in In progress",
        async () => (await count(on, inColumn("In progress"))) === 1,
      );
    });
    // At a phone's width the columns stack, each at the page's width.
    const narrow = await openPage(lane, "/cards");
    try {
      await narrow.page.setViewportSize({ width: 390, height: 844 });
      await narrow.until(
        "the board shows three cards",
        async () => (await count(narrow, "main [data-card]")) === 3,
      );
      const boxes = await narrow.page
        .locator("main [data-column]")
        .evaluateAll((columns) => columns.map((column) => column.getBoundingClientRect()));
      expect(boxes.map((box) => box.left)).toEqual([
        boxes[0]!.left,
        boxes[0]!.left,
        boxes[0]!.left,
      ]);
      expect(boxes[1]!.top).toBeGreaterThan(boxes[0]!.bottom - 1);
      expect(
        await narrow.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      await parity(narrow, "board-narrow");
      expect(narrow.errors).toEqual([]);
    } finally {
      await narrow.context.close();
    }
  }, 600_000);

  // After the board case, as its pages join the navigation too.
  it("parity: a Dashboard's count cards, chart and latest records beside its collection's CRUD, and on a phone-width screen (the support-dashboard brief)", async () => {
    const { lane } = await stack();
    const status = (value: string) => ({ status: { equals: value } });
    const made = await write(lane, [
      {
        kind: "assembly.create",
        blueprint: "CRUD",
        params: {
          collection: "ticket",
          fields: [
            { name: "title", type: "text", required: true },
            { name: "priority", type: "enum", values: ["low", "normal", "urgent"] },
            { name: "status", type: "enum", values: ["open", "in progress", "resolved"] },
          ],
          titleField: "title",
        },
      },
      {
        kind: "assembly.create",
        blueprint: "Dashboard",
        params: {
          collection: "ticket",
          titleField: "title",
          title: "Support dashboard",
          counts: [
            { label: "Open", where: status("open") },
            { label: "In progress", where: status("in progress") },
            { label: "Resolved", where: status("resolved"), description: "All time" },
          ],
          chartField: "priority",
          listTitle: "Latest tickets",
          listSortField: "title",
          listLimit: 3,
        },
        placements: { main: { kind: "route", routePath: "/support" } },
      },
    ]);
    await seed(lane, "ticket", [
      { title: "Printer jams", priority: "low", status: "open" },
      { title: "VPN drops", priority: "urgent", status: "open" },
      { title: "Reset password", priority: "normal", status: "resolved" },
      { title: "Laptop slow", priority: "normal", status: "in progress" },
    ]);
    await onPage(lane, "/support", async (on) => {
      const cards = "main > section:first-of-type > *";
      await on.until(
        "the cards count the tickets",
        async () =>
          (await on.page.locator(cards).allTextContents()).join("|") ===
          "Open2|In progress1|Resolved1All time",
      );
      expect(await on.page.locator("main h1").textContent()).toBe("Support dashboard");
      expect(await on.page.locator("main h2").allTextContents()).toEqual([
        "Tickets by priority",
        "Latest tickets",
      ]);
      // The latest three by title, descending, each linking to its record page.
      await on.until(
        "the list shows three tickets",
        async () => (await count(on, 'main tbody tr:has(a[href^="/ticket/"])')) === 3,
      );
      expect(await on.page.locator("main tbody tr a").allTextContents()).toEqual([
        "VPN drops",
        "Reset password",
        "Printer jams",
      ]);
      expect(await count(on, 'main header button:text-is("New")')).toBe(1);
      expect(await count(on, ROW_MENU)).toBe(3);
      // The chart fills its section's width.
      const widths = () =>
        on.page.evaluate(() => {
          const canvas = document.querySelector("main canvas")!;
          return [
            canvas.getBoundingClientRect().width,
            canvas.closest("section")!.getBoundingClientRect().width,
          ];
        });
      await on.until("the chart fills its section", async () => {
        const [chart, section] = await widths();
        return Math.abs(chart! - section!) < 1;
      });
      await parity(on, "dashboard");
      // Narrow: two cards a row, and nothing wider than the screen.
      await on.page.setViewportSize({ width: 390, height: 844 });
      await on.until("the page fits a phone-width screen", () =>
        on.page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      );
      const tops = await on.page
        .locator(cards)
        .evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().top));
      expect(tops[0]).toBe(tops[1]);
      expect(tops[2]).toBeGreaterThan(tops[0]!);
      // chartValueLabels: each bar's count is page text just above its bar, in the bars' order
      // (low 1, normal 2, urgent 18), evenly spaced like the bars, its category read before it.
      // The tallest bar, last, reaches the axis's end under the top-right legend: its label sits
      // inside the canvas on nothing the chart drew, the legend included.
      await on.page.setViewportSize({ width: 1280, height: 900 });
      await seed(
        lane,
        "ticket",
        Array.from({ length: 17 }, (_, at) => ({
          title: `Queued ${at + 1}`,
          priority: "urgent",
          status: "open",
        })),
      );
      await write(lane, [
        {
          kind: "assembly.update",
          id: made.entries[1].assembly.id,
          changes: { params: { chartValueLabels: true } },
        },
      ]);
      await on.goto("/support");
      const placed = () =>
        on.page.evaluate(() => {
          const canvas = document.querySelector<HTMLCanvasElement>("main canvas");
          const labels = [...document.querySelectorAll<HTMLElement>('[data-slot="chart-value"]')];
          if (canvas === null || labels.some((label) => label.style.visibility === "hidden"))
            return null;
          const frame = canvas.getBoundingClientRect();
          const pixels = canvas.getContext("2d")!;
          const scale = canvas.width / frame.width;
          return labels.map((label) => {
            const box = label.getBoundingClientRect();
            const x = box.left + box.width / 2 - frame.left;
            // The canvas 6px under the label's bottom edge: inside the bar it labels.
            const below = pixels.getImageData(
              Math.round(x * scale),
              Math.round((box.bottom + 6 - frame.top) * scale),
              1,
              1,
            ).data[3]!;
            // Every canvas pixel under the label, a pixel in from its edges, is blank.
            const under = pixels.getImageData(
              Math.round((box.left + 1 - frame.left) * scale),
              Math.round((box.top + 1 - frame.top) * scale),
              Math.max(1, Math.round((box.width - 2) * scale)),
              Math.max(1, Math.round((box.height - 2) * scale)),
            ).data;
            return {
              text: label.textContent,
              x,
              top: box.top - frame.top,
              inside:
                box.left >= frame.left &&
                box.right <= frame.right &&
                box.top >= frame.top &&
                box.bottom <= frame.bottom,
              onBar: below > 0,
              clear: under.every((value, at) => at % 4 !== 3 || value === 0),
            };
          });
        });
      // Placed at once from where each bar ends; the bar reaches its label when it stops growing.
      let labels: Awaited<ReturnType<typeof placed>> = null;
      await on.until("the chart labels each bar with its count, just above it", async () => {
        labels = await placed();
        return (
          labels?.map((label) => label.text).join("|") === "low: 1|normal: 2|urgent: 18" &&
          labels.every((label) => label.inside && label.onBar)
        );
      });
      const [low, normal, urgent] = labels!;
      expect(urgent!.clear).toBe(true);
      expect(urgent!.top).toBeLessThan(normal!.top);
      expect(normal!.top).toBeLessThan(low!.top);
      expect(low!.x).toBeLessThan(normal!.x);
      expect(Math.abs(normal!.x - low!.x - (urgent!.x - normal!.x))).toBeLessThan(2);
    });
  }, 600_000);

  // Last, as its pages join the navigation the earlier snapshots hold.
  it("parity: a CRUD's read-only page books a class from its row's Book, confirms, and reads Full once the class is; two racing bookings of the last spot save one (the class-booking brief)", async () => {
    const { lane } = await stack();
    const classFields = [
      { name: "name", type: "text", required: true },
      { name: "day", type: "text", required: true },
      { name: "time", type: "text", required: true },
      { name: "capacity", type: "number", required: true },
    ];
    const made = await write(lane, [
      { kind: "collection.create", name: "yogaClass", fields: classFields },
      {
        kind: "assembly.create",
        blueprint: "CRUD",
        params: {
          collection: "booking",
          fields: [
            { name: "name", type: "text", required: true },
            { name: "email", type: "text", required: true },
            { name: "class", type: "relationship", collection: "yogaClass", required: true },
          ],
          titleField: "name",
          withRecordPage: false,
        },
        placements: { main: { kind: "route", routePath: "/bookings" } },
      },
      {
        kind: "assembly.create",
        blueprint: "CRUD",
        params: {
          collection: "yogaClass",
          fields: classFields,
          titleField: "name",
          withReadOnlyPage: true,
          readOnlyTitle: "Classes",
          rowCreateCollection: "booking",
          rowCreateField: "classId",
          rowCreateLabel: "Book",
          rowCreateConfirmation: "You're booked. See you in class.",
          capacityField: "capacity",
        },
        placements: {
          main: { kind: "route", routePath: "/studio" },
          readOnly: { kind: "route", routePath: "/classes" },
        },
      },
    ]);
    const [sunrise, evening] = await seed(lane, "yogaClass", [
      { name: "Sunrise Flow", day: "Monday", time: "7:00", capacity: 1 },
      { name: "Evening Yin", day: "Wednesday", time: "18:00", capacity: 2 },
    ]);
    const bookingsOf = async (id: string) =>
      (await call(lane, "data_count", { collection: "booking", where: { classId: id } })).count;
    const rowButton = (name: string) => `main tbody tr:has-text("${name}") button`;
    await onPage(lane, "/classes", async (on) => {
      await on.until(
        "each class shows Book",
        async () =>
          (await on.page.locator("main tbody button").allTextContents()).join("|") === "Book|Book",
      );
      expect(await on.page.locator("main h1").textContent()).toBe("Classes");
      // No row menu trigger: the read-only page writes only through Book.
      expect(await count(on, "main tbody button[aria-label^='Actions for']")).toBe(0);
      await parity(on, "read-only-row-create");
      // Book Evening Yin: the form asks a name and an email, then confirms.
      await on.page.locator(rowButton("Evening Yin")).click();
      await on.until("the booking dialog opens", async () => (await count(on, DIALOG_FORM)) === 1);
      expect(await on.page.locator("[role=dialog] h2").textContent()).toBe("Book");
      const form = on.page.locator(DIALOG_FORM);
      expect(await form.locator("label").allTextContents()).toEqual(["Name", "Email"]);
      await form.getByLabel("Name", { exact: true }).fill("Ana");
      await form.getByLabel("Email", { exact: true }).fill("ana@example.com");
      await form.locator('button:text-is("Book")').click();
      await on.until(
        "the confirmation shows",
        async () =>
          (await count(on, DIALOG_FORM)) === 0 &&
          (await on.page.locator("[role=dialog] h2").allTextContents()).join() ===
            "You're booked. See you in class.",
      );
      await on.page.locator('[role=dialog] button:text-is("Done")').click();
      await on.until(
        "the confirmation closes",
        async () => (await count(on, "[role=dialog]")) === 0,
      );
      expect(await bookingsOf(evening!)).toBe(1);
      // One spot of two is taken: Evening Yin still books.
      expect(await on.page.locator(rowButton("Evening Yin")).textContent()).toBe("Book");
      // Two bookings of Sunrise Flow's one spot at once: the page's create call, sent twice
      // together without its submission correlation, saves one and the server refuses the other.
      const answers: string[] = [];
      await on.page.route("**/_server/data/**", async (route) => {
        const request = route.request();
        const args = request.method() === "POST" ? (request.postDataJSON() as unknown) : undefined;
        if (!Array.isArray(args) || args[0] !== sunrise) return route.continue();
        const headers = Object.fromEntries(
          Object.entries(await request.allHeaders()).filter(
            ([name]) =>
              name !== "content-length" &&
              !name.startsWith("x-karst-submission") &&
              !name.startsWith("x-karst-invocation"),
          ),
        );
        const send = () =>
          on.page.request.fetch(request.url(), {
            method: "POST",
            headers,
            data: request.postData() ?? "",
          });
        const responses = await Promise.all([send(), send()]);
        for (const response of responses) answers.push(await response.text());
        await route.fulfill({ response: responses[0]! });
      });
      await on.page.locator(rowButton("Sunrise Flow")).click();
      await on.until("the booking dialog opens", async () => (await count(on, DIALOG_FORM)) === 1);
      await form.getByLabel("Name", { exact: true }).fill("Ben");
      await form.getByLabel("Email", { exact: true }).fill("ben@example.com");
      await form.locator('button:text-is("Book")').click();
      await on.until("both calls answered", async () => answers.length === 2);
      expect(answers.map((answer) => JSON.parse(answer) as unknown).sort()).toEqual([false, true]);
      expect(await bookingsOf(sunrise!)).toBe(1);
      await on.page.unroute("**/_server/data/**");
      await on.page.keyboard.press("Escape");
      await on.until(
        "the full class reads Full, disabled",
        async () =>
          (await on.page.locator(rowButton("Sunrise Flow")).textContent()) === "Full" &&
          (await on.page.locator(rowButton("Sunrise Flow")).isDisabled()),
      );
      // As cards: each card keeps its button, and its day, time and capacity are lines on it.
      await write(lane, [
        {
          kind: "assembly.update",
          id: made.entries[2].assembly.id,
          changes: { params: { readOnlyPresentation: "cards" } },
        },
      ]);
      await on.goto("/classes");
      const card = (name: string) => `main [data-row-id]:has-text("${name}")`;
      await on.until(
        "each class is a card with its button",
        async () =>
          (await on.page.locator("main [data-row-id] button").allTextContents()).join("|") ===
          "Book|Full",
      );
      expect(await on.page.locator(`${card("Sunrise Flow")} button`).isDisabled()).toBe(true);
      expect(await on.page.locator(`${card("Evening Yin")} dl > div`).allTextContents()).toEqual([
        "Day" + "Wednesday",
        "Time" + "18:00",
        "Capacity" + "2",
      ]);
      await parity(on, "read-only-row-create-cards");
      // readOnlyTitleLinks: each card's title opens the class's record page and the card keeps
      // its button; the record page still returns to the staff list.
      await write(lane, [
        {
          kind: "assembly.update",
          id: made.entries[2].assembly.id,
          changes: { params: { readOnlyTitleLinks: true } },
        },
      ]);
      await on.goto("/classes");
      await on.until(
        "each card's title links to its record page beside its button",
        async () =>
          (await on.page.locator("main [data-row-id] a[data-card-link]").allTextContents()).join(
            "|",
          ) === "Evening Yin|Sunrise Flow" &&
          (await on.page.locator("main [data-row-id] button").allTextContents()).join("|") ===
            "Book|Full",
      );
      // Book opens its form, above the title link's overlay.
      await on.page.locator(`${card("Evening Yin")} button`).click();
      await on.until("the booking dialog opens", async () => (await count(on, DIALOG_FORM)) === 1);
      await on.page.keyboard.press("Escape");
      await on.until("the dialog closes", async () => (await count(on, "[role=dialog]")) === 0);
      await on.page.locator(`${card("Evening Yin")} a[data-card-link]`).click();
      await on.until(
        "the record page heads with the class's name",
        async () =>
          (await count(on, "main h1")) === 1 &&
          (await on.page.locator("main h1").textContent()) === "Evening Yin",
      );
      expect(
        await on.page.evaluate(() =>
          document
            .querySelector("main h1")!
            .parentElement!.querySelector("a")!
            .getAttribute("href"),
        ),
      ).toBe("/studio");
    });
  }, 600_000);

  // Last: the shell's layout changes every page the earlier snapshots hold.
  it("parity: the app's navLayout puts the navigation in a bar across the top, then the shell's layout puts that bar above a sidebar (the cafe-menu trials)", async () => {
    const { lane } = await stack();
    const instances = (await call(lane, "template_instance_list", {})).instances as {
      id: string;
      item: string;
    }[];
    const shell = instances.find((row) => row.item === "library:AppShell")!;
    const read = await call(lane, "template_instance_read", { id: shell.id });
    const navigation: Part = {
      id: shell.id,
      childKey: read.instance.record.fills.navigation.key as string,
    };
    const layout = (value: string) =>
      updateChild(lane, navigation, "navigation", "AppShellNav", { layout: literal(value) });
    // The bar's box, the main element's, and whether the links sit in the bar or in a sidebar.
    const boxes = (on: Opened) =>
      on.page.evaluate(() => {
        const box = (element: Element | null) => {
          const rect = element?.getBoundingClientRect();
          return rect === undefined ? null : [rect.left, rect.top, rect.width, rect.height];
        };
        const visible = (element: Element) => element.getBoundingClientRect().width > 0;
        return {
          // The application's area: the Helm panel takes the window's start.
          app: box(document.querySelector("div[data-project-application]")),
          bar: box(document.querySelector("header:has([data-sidebar=trigger])")),
          main: box(document.querySelector("main")),
          footer: box(document.querySelector("footer")),
          barLinks: [...document.querySelectorAll('header nav[aria-label="Main"] a')]
            .filter(visible)
            .map((link) => link.textContent),
          sidebarLinks: [...document.querySelectorAll('nav[aria-label="Main"]:not(header *) a')]
            .filter(visible)
            .map((link) => link.textContent),
          sidebar: box(document.querySelector('nav[aria-label="Main"]:not(header *)')),
          content: box(document.querySelector("#app-content")),
          heading: box(document.querySelector("main h1")),
          // The application mount is the page's scroll container (browser-shell's project CSS).
          scrollTop: document.querySelector("div[data-project-application]")!.scrollTop,
          scrolls: (({ scrollHeight, clientHeight }) => scrollHeight > clientHeight)(
            document.querySelector("div[data-project-application]")!,
          ),
        };
      });
    const scrollToEnd = (on: Opened) =>
      on.page.evaluate(() => {
        const mount = document.querySelector("div[data-project-application]")!;
        mount.scrollTop = mount.scrollHeight;
      });
    // On a screen too short for the page: scrolled to its end, the bar stays at the top and the
    // sidebar's links where they were; the skip link and an in-page jump (scrollIntoView, as a
    // fragment link scrolls) land their target below the 48 px bar, not under it.
    const stickyAndJumps = async (on: Opened) => {
      await on.page.setViewportSize({ width: VIEWPORT.width, height: 300 });
      const top = await boxes(on);
      expect(top.scrolls).toBe(true);
      await scrollToEnd(on);
      const end = await boxes(on);
      expect(end.scrollTop).toBeGreaterThan(0);
      expect(end.bar![1]).toBe(0);
      expect(end.sidebar?.[1], "the sidebar's links stay under the bar").toBe(top.sidebar?.[1]);
      await on.page.locator('a[href="#app-content"]').focus();
      await on.page.keyboard.press("Enter");
      await on.until("the skip link focuses the page", () =>
        on.page.evaluate(() => document.activeElement?.id === "app-content"),
      );
      expect((await boxes(on)).content![1], "the skip link's target lands below the bar").toBe(48);
      await scrollToEnd(on);
      await on.page.evaluate(() => document.querySelector("main h1")!.scrollIntoView());
      const jumped = await boxes(on);
      expect(jumped.scrollTop).toBeGreaterThan(0);
      expect(jumped.heading![1], "the jumped-to heading lands below the bar").toBe(48);
      await on.page.setViewportSize(VIEWPORT);
    };

    // A long name, so the narrow bar must truncate it; the footer text is the page's last row.
    await write(lane, [
      {
        kind: "app.update",
        name: "The Riverside Coffee and Yoga Collective",
        tagline: "Open every morning",
        footer: "Since 2026",
      },
    ]);
    // The default sidebar layout sets no scroll padding: its narrow bar is not sticky.
    await onPage(lane, "/people", async (on) => {
      await on.until(
        "the sidebar lists the links",
        async () => (await count(on, '[data-sidebar=sidebar] a[href="/people"]')) > 0,
      );
      expect(
        await on.page.evaluate(() =>
          [document.documentElement, document.querySelector("div[data-project-application]")!].map(
            (element) => getComputedStyle(element).scrollPaddingTop,
          ),
        ),
      ).toEqual(["auto", "auto"]);
    });

    // The app's layout, which the shell's AppShellNav takes without a layout of its own.
    await write(lane, [{ kind: "app.update", navLayout: "header" }]);
    await onPage(lane, "/people", async (on) => {
      await on.until("the links sit in the bar", async () => (await boxes(on)).barLinks.length > 0);
      const wide = await boxes(on);
      expect(wide.barLinks).toContain("People");
      expect(wide.sidebarLinks).toEqual([]);
      // The bar spans the application at its top; the page starts under it, as wide.
      const [appLeft, , appWidth] = wide.app!;
      expect(wide.bar).toEqual([appLeft, 0, appWidth, 48]);
      expect(wide.main![0]).toBe(appLeft);
      expect(wide.main![1]).toBeGreaterThanOrEqual(48);
      expect(wide.main![2]).toBe(appWidth);
      // The bar shows the name and the tagline; the footer text spans the application under the page.
      expect(await on.page.locator("header > div").first().innerText()).toBe(
        "The Riverside Coffee and Yoga Collective\nOpen every morning",
      );
      expect(wide.footer![0]).toBe(appLeft);
      expect(wide.footer![2]).toBe(appWidth);
      expect(wide.footer![1]).toBeGreaterThanOrEqual(wide.main![1] + wide.main![3]);
      expect(
        await on.page.locator('header nav[aria-label="Main"] a[aria-current="page"]').textContent(),
      ).toBe("People");
      await parity(on, "shell-header");
      expect(wide.scrolls).toBe(false);
      await stickyAndJumps(on);
      // Narrow: the bar keeps the title; its Menu button opens the links in a sheet.
      await on.page.setViewportSize({ width: 390, height: 844 });
      await on.until("the bar's links hide", async () => (await boxes(on)).barLinks.length === 0);
      expect(
        await on.page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      ).toBe(true);
      // From the keyboard: at this width the Helm panel covers the page. Menu opens the sheet
      // once the shell reads the phone width, which unmounts the bar's links; a press before
      // that opens the desktop sidebar.
      await on.until(
        "the shell reads the phone width",
        async () => (await count(on, 'header nav[aria-label="Main"]')) === 0,
      );
      await on.page.locator('header button[aria-label="Menu"]').focus();
      await on.page.keyboard.press("Enter");
      await on.until("the sheet lists the links", async () =>
        (await boxes(on)).sidebarLinks.includes("People"),
      );
    });

    // The shell's own layout wins over the app's.
    await layout("header-sidebar");
    await onPage(lane, "/people", async (on) => {
      await on.until(
        "the links sit in a sidebar",
        async () => (await boxes(on)).sidebarLinks.length > 0,
      );
      const wide = await boxes(on);
      expect(wide.barLinks).toEqual([]);
      expect(wide.sidebarLinks).toContain("People");
      // The bar spans the application; the links and the page sit side by side under it.
      expect(wide.bar).toEqual([wide.app![0], 0, wide.app![2], 48]);
      const [left, top, width] = wide.sidebar!;
      expect(top).toBeGreaterThanOrEqual(48);
      expect(wide.main![0]).toBeGreaterThanOrEqual(left! + width!);
      expect(wide.main![1]).toBeGreaterThanOrEqual(48);
      // The footer text sits under the page, beside the sidebar, which runs to the screen's foot.
      expect([wide.footer![0], wide.footer![2]]).toEqual([wide.content![0], wide.content![2]]);
      expect(wide.footer![1]).toBeGreaterThanOrEqual(wide.main![1] + wide.main![3]);
      await parity(on, "shell-header-sidebar");
      // A short page with footer text fits the screen.
      expect(wide.scrolls, "a short page does not scroll").toBe(false);
      expect(wide.footer![1] + wide.footer![3], "the footer text ends at the screen's foot").toBe(
        VIEWPORT.height,
      );
      await stickyAndJumps(on);
    });
  }, 600_000);

  // After every snapshot, as its pages join the navigation. Live-brief runs 20261127T150010480Z-bab75f
  // and 20261127T181832856Z-08d49a, recipe-box: no write the model found listed a recipe's
  // ingredients with their quantities on its page and an ingredient's recipes on the ingredient's.
  it("a many-to-many link with a quantity, the ManyToMany entry the hasMany refusal prints: a recipe's page lists its ingredients with their quantities, New there links a new one to the recipe, and an ingredient's page lists the recipes that use it and then their count (the recipe-box brief)", async () => {
    const { lane } = await stack();
    const crud = (collection: string, fields: readonly object[], titleField: string) => ({
      kind: "assembly.create",
      blueprint: "CRUD",
      params: { collection, fields, titleField },
    });
    const ingredient = crud("ingredient", [{ name: "name", type: "text", required: true }], "name");
    const recipe = (extra: readonly object[]) =>
      crud(
        "recipe",
        [
          { name: "title", type: "text", required: true },
          { name: "steps", type: "text", multiline: true },
          ...extra,
        ],
        "title",
      );
    const refused = await call(lane, "application_write", {
      operations: [
        ingredient,
        recipe([
          { name: "ingredients", type: "relationship", collection: "ingredient", hasMany: true },
        ]),
      ],
    });
    expect(refused.status, JSON.stringify(refused)).toBe("refused");
    // The entry the refusal prints, its own field renamed as the refusal says.
    const message = refused.diagnostics[0].message as string;
    const start = message.indexOf('{"kind":"recipe.expand"');
    const printed = message.slice(start, message.indexOf("}}. It saves as written", start) + 2);
    const link = JSON.parse(printed.replaceAll('"note"', '"quantity"')) as Record<string, unknown>;
    const made = await write(lane, [ingredient, recipe([]), link]);
    expect(made.entries[2].expanded.crud.related).toEqual([
      expect.objectContaining({
        field: "recipe",
        instance: made.entries[1].assembly.parts.record.id,
      }),
      expect.objectContaining({
        field: "ingredient",
        instance: made.entries[0].assembly.parts.record.id,
      }),
    ]);
    const [flour, bananas, butter, eggs, milk] = await seed(lane, "ingredient", [
      { name: "flour" },
      { name: "bananas" },
      { name: "butter" },
      { name: "eggs" },
      { name: "milk" },
    ]);
    const [bananaBread, pancakes] = await seed(lane, "recipe", [
      { title: "Banana bread", steps: "Mash, mix and bake." },
      { title: "Pancakes", steps: "Whisk and fry." },
    ]);
    await seed(lane, "recipeIngredient", [
      { recipeId: bananaBread, ingredientId: flour, quantity: "200 g" },
      { recipeId: bananaBread, ingredientId: bananas, quantity: "3" },
      { recipeId: bananaBread, ingredientId: butter, quantity: "100 g" },
      { recipeId: pancakes, ingredientId: flour, quantity: "150 g" },
      { recipeId: pancakes, ingredientId: eggs, quantity: "2" },
      { recipeId: pancakes, ingredientId: milk, quantity: "300 ml" },
    ]);
    // Each row of the page's related list: its cells' text.
    const SECTION = "main section:has(h3)";
    const rows = (on: Opened) =>
      on.page.evaluate(
        (section) =>
          [...document.querySelectorAll(`${section} tbody tr`)].map((row) =>
            [...row.querySelectorAll("td")].map((cell) => cell.textContent!.trim()),
          ),
        SECTION,
      );
    const listed = async (on: Opened, expected: readonly (readonly string[])[]) => {
      await on.until(
        "the related list shows its rows",
        async () => (await rows(on)).length === expected.length,
      );
      expect(await rows(on)).toEqual(expect.arrayContaining(expected.map((row) => [...row])));
    };
    await onPage(lane, `/recipe/${bananaBread}`, async (on) => {
      await listed(on, [
        ["200 g", "flour"],
        ["3", "bananas"],
        ["100 g", "butter"],
      ]);
      // New under Ingredients links the new row to this recipe: its form asks only the quantity and the ingredient.
      const ingredients = "main section:has(h3:text-is('Ingredients'))";
      await on.page.locator(`${ingredients} button:text-is("New")`).click();
      await on.until("the create dialog opens", async () => (await count(on, DIALOG_FORM)) === 1);
      expect(await count(on, `${DIALOG_FORM} button[aria-label="Recipe"]`)).toBe(0);
      await on.page.locator(DIALOG_FORM).getByLabel("Quantity", { exact: true }).fill("1 tsp");
      await on.page.locator(`${DIALOG_FORM} button[aria-label="Ingredient"]`).click();
      const option = on.page.locator("[role=listbox] [role=option]", { hasText: "milk" });
      await on.until("the Ingredient options open", async () => (await option.count()) > 0);
      await option.first().click();
      await on.page.locator(`${DIALOG_FORM} button:text-is("Create")`).click();
      await on.until("the dialog closes", async () => (await count(on, DIALOG_FORM)) === 0);
      await listed(on, [
        ["200 g", "flour"],
        ["3", "bananas"],
        ["100 g", "butter"],
        ["1 tsp", "milk"],
      ]);
    });
    await onPage(lane, `/ingredient/${flour}`, (on) =>
      listed(on, [
        ["200 g", "Banana bread"],
        ["150 g", "Pancakes"],
      ]),
    );
    // The follow-up: how many recipes use each ingredient, on its page, labelled Recipe count.
    const instances = (await call(lane, "template_instance_list", {})).instances as {
      id: string;
      path: string;
    }[];
    const page = instances.find((row) => row.path === "src/routes/ingredient/[id].tsx")!.id;
    const read = await call(lane, "template_instance_read", { id: page });
    await updateChild(
      lane,
      { id: page, childKey: read.instance.record.fills.detail.key as string },
      "detail",
      "RecordDetail",
      {
        aggregateFields: literal([
          {
            key: "recipeCount",
            header: "Recipe count",
            relatedCollection: "recipeIngredient",
            parentField: "ingredientId",
            aggregate: "count",
          },
        ]),
      },
    );
    const counted = (on: Opened) =>
      on.page.evaluate(
        () =>
          [...document.querySelectorAll("main dt")]
            .find((term) => term.textContent === "Recipe count")
            ?.nextElementSibling?.textContent?.trim() ?? null,
      );
    await onPage(lane, `/ingredient/${flour}`, async (on) => {
      await on.until("the page shows the recipe count", async () => (await counted(on)) === "2");
      await listed(on, [
        ["200 g", "Banana bread"],
        ["150 g", "Pancakes"],
      ]);
    });
    await onPage(lane, `/ingredient/${milk}`, async (on) => {
      await on.until("milk's page shows its count", async () => (await counted(on)) === "2");
    });
  }, 600_000);

  // After every snapshot, as its pages join the navigation.
  it("one instance.update shows each tool's latest loan's due date as On loan until on its card, and nothing on a tool without a loan (the tool-library brief)", async () => {
    const { lane } = await stack();
    const made = await write(lane, [
      {
        kind: "assembly.create",
        blueprint: "CRUD",
        params: {
          collection: "tools",
          fields: [
            { name: "name", type: "text", required: true },
            { name: "description", type: "text" },
          ],
          titleField: "name",
          withReadOnlyPage: true,
          readOnlyTitle: "Tools",
          readOnlyPresentation: "cards",
        },
        placements: { readOnly: { kind: "route", routePath: "/tool-library" } },
      },
      {
        kind: "collection.create",
        name: "loans",
        fields: [
          { name: "tool", type: "relationship", collection: "tools", required: true },
          { name: "borrower", type: "text", required: true },
          { name: "dueDate", type: "date", required: true },
        ],
      },
    ]);
    const [drill] = await seed(lane, "tools", [
      { name: "Cordless drill" },
      { name: "Hedge trimmer" },
      { name: "Ladder" },
    ]);
    await seed(lane, "loans", [{ toolId: drill, borrower: "Sam Okafor", dueDate: "2026-12-05" }]);
    const id = made.entries[0].assembly.parts.readOnly.id as string;
    const read = await call(lane, "template_instance_read", { id });
    await updateList(
      lane,
      { id, childKey: read.instance.record.fills.list.key as string },
      {
        aggregateColumns: literal([
          {
            key: "onLoanUntil",
            header: "On loan until",
            relatedCollection: "loans",
            parentField: "toolId",
            aggregate: "latest",
            valueField: "dueDate",
            orderField: "dueDate",
          },
        ]),
      },
    );
    await onPage(lane, "/tool-library", async (on) => {
      const lines = (name: string) =>
        on.page.locator(`main [data-row-id]:has-text("${name}") dl > div`).allTextContents();
      await on.until(
        "the drill's card shows its due date",
        async () => (await lines("Cordless drill")).join("|") === "On loan until" + "Dec 5, 2026",
      );
      expect(await on.page.locator("main [data-row-id]").count()).toBe(3);
      expect(await lines("Hedge trimmer")).toEqual([]);
      expect(await lines("Ladder")).toEqual([]);
    });
  }, 600_000);

  it("a CRUD with slugField title serves each article at /articles/<title slug>: titles and the board's Open link there, an unknown slug shows no record, a taken title refuses the create, a renamed article moves its page, and two titles with one slug alert (the readable record URLs brief)", async () => {
    const { lane } = await stack();
    await write(lane, [
      {
        kind: "assembly.create",
        blueprint: "CRUD",
        params: {
          collection: "articles",
          fields: [
            { name: "title", type: "text", required: true, unique: true },
            { name: "stage", type: "enum", values: ["Draft", "Published"], default: "Draft" },
          ],
          titleField: "title",
          slugField: "title",
          boardField: "stage",
        },
        placements: { board: { kind: "route", routePath: "/article-board" } },
      },
    ]);
    await seed(lane, "articles", [
      { title: "Banana bread", stage: "Published" },
      { title: "Crème brûlée" },
    ]);
    const paths = ((await call(lane, "template_instance_list", {})).instances as { path: string }[])
      .map((row) => row.path)
      .filter((path) => path.startsWith("src/routes/articles"));
    expect(paths).toContain("src/routes/articles/[title].tsx");
    const heading = async (on: Opened) => on.page.locator("main h1").textContent();
    await onPage(lane, "/articles", async (on) => {
      await on.until(
        "the list links each title by its slug",
        async () =>
          (await count(on, 'main a[href="/articles/banana-bread"]')) === 1 &&
          (await count(on, 'main a[href="/articles/creme-brulee"]')) === 1,
      );
      await on.page.locator('main a[href="/articles/banana-bread"]').click();
      await on.until(
        "the record page shows Banana bread at its slug",
        async () =>
          new URL(on.page.url()).pathname === "/articles/banana-bread" &&
          (await heading(on)) === "Banana bread",
      );
      // A slug no title has shows the detail's empty state.
      await on.goto("/articles/no-such-article");
      await on.until(
        "an unknown slug shows no record",
        async () =>
          (await on.page.locator("main").textContent())?.includes("No record selected.") === true,
      );
      // A title another article has refuses the create, and no record is added.
      await on.goto("/articles");
      await on.page.getByRole("button", { name: "New" }).click();
      const dialog = on.page.getByRole("dialog");
      await dialog.getByLabel("Title").fill("Banana bread");
      await dialog.getByRole("button", { name: "Create" }).click();
      await on.until(
        "the create reports the taken title",
        async () => (await dialog.getByRole("alert").count()) > 0,
      );
      const found = await call(lane, "data_find", { collection: "articles" });
      expect(found.rows.length).toBe(2);
    });
    // A list row's menu changes the board's field in place: Stage, the row's value checked.
    await onPage(lane, "/articles", async (on) => {
      const row = 'main tr:has-text("Crème brûlée")';
      await on.until("the list shows Crème brûlée", async () => (await count(on, row)) === 1);
      const radios = async () =>
        on.page
          .getByRole("menuitemradio")
          .evaluateAll((items) =>
            items.map((item) => [item.textContent?.trim(), item.getAttribute("aria-checked")]),
          );
      const openStage = async () => {
        await on.page.locator(`${row} [data-slot=action-menu] button`).click();
        const stage = on.page.getByRole("menuitem", { name: "Stage" });
        await on.until("the row menu is open", async () => (await stage.count()) === 1);
        await stage.click();
        await on.until(
          "the Stage submenu is open",
          async () => (await on.page.getByRole("menuitemradio").count()) === 2,
        );
      };
      await openStage();
      expect(
        (await on.page.getByRole("menuitem").allTextContents()).map((text) => text.trim()),
      ).toEqual(["Stage", "Edit", "Delete"]);
      expect(await radios()).toEqual([
        ["Draft", "true"],
        ["Published", "false"],
      ]);
      await on.page.getByRole("menuitemradio", { name: "Published" }).click();
      await on.until("the menu closes", async () => (await count(on, '[role="menu"]')) === 0);
      await on.until("the row's stage is Published", async () => {
        const found = await call(lane, "data_find", {
          collection: "articles",
          where: { title: { equals: "Crème brûlée" } },
        });
        return found.rows?.[0]?.stage === "Published";
      });
      // The refetched row shows and checks its new value.
      await on.until(
        "the row shows Published",
        async () => (await on.page.locator(row).textContent())?.includes("Published") === true,
      );
      await openStage();
      expect(await radios()).toEqual([
        ["Draft", "false"],
        ["Published", "true"],
      ]);
      expect(on.errors).toEqual([]);
    });
    // A rename on the record page keeps the page on its record; links follow the new title.
    await onPage(lane, "/articles/banana-bread", async (on) => {
      await on.until(
        "the record page shows Banana bread",
        async () => (await heading(on)) === "Banana bread",
      );
      await on.page.getByRole("button", { name: "Edit" }).click();
      const dialog = on.page.getByRole("dialog");
      await dialog.getByLabel("Title").fill("Banana loaf");
      await dialog.getByRole("button", { name: "Save" }).click();
      await on.until(
        "the page shows the new title",
        async () =>
          (await heading(on)) === "Banana loaf" &&
          (await on.page.getByRole("dialog").count()) === 0,
      );
      await on.goto("/articles");
      await on.until(
        "the list links the new slug",
        async () => (await count(on, 'main a[href="/articles/banana-loaf"]')) === 1,
      );
      await on.goto("/articles/banana-bread");
      await on.until(
        "the old slug shows no record",
        async () =>
          (await on.page.locator("main").textContent())?.includes("No record selected.") === true,
      );
    });
    // Two titles with one slug: that URL alerts and shows neither.
    await seed(lane, "articles", [{ title: "Banana Loaf!" }]);
    await onPage(lane, "/articles/banana-loaf", async (on) => {
      await on.until(
        "the shared slug alerts",
        async () =>
          (await on.page.locator('main [role="alert"]').textContent()) ===
          "Several records share this address. Rename one to show it here.",
      );
      expect(await on.page.locator("main h1").count()).toBe(0);
    });
    // The board's Open fills the slug from the card's record.
    await onPage(lane, "/article-board", async (on) => {
      const card = 'main [data-card]:has-text("Crème brûlée")';
      await on.until("the board shows its cards", async () => (await count(on, card)) === 1);
      await on.page.locator(`${card} [data-slot=action-menu] button`).click();
      const open = on.page.getByRole("menuitem", { name: "Open" });
      await on.until("the card menu is open", async () => (await open.count()) === 1);
      await open.click();
      await on.until(
        "Open shows Crème brûlée at its slug",
        async () =>
          new URL(on.page.url()).pathname === "/articles/creme-brulee" &&
          (await heading(on)) === "Crème brûlée",
      );
    });
  }, 600_000);

  it("a CRUD whose slugField is a dedicated slug field serves each guide at /guides/<slug>, its title and a list row's Open linking there (the readable record URLs brief)", async () => {
    const { lane } = await stack();
    await write(lane, [
      {
        kind: "assembly.create",
        blueprint: "CRUD",
        params: {
          collection: "guides",
          fields: [
            { name: "title", type: "text", required: true },
            { name: "slug", type: "text", required: true, unique: true },
          ],
          titleField: "title",
          slugField: "slug",
        },
      },
      {
        kind: "instance.create",
        template: { library: "CollectionPage" },
        fills: {
          collection: literal("guides"),
          list: {
            kind: "child-template",
            template: { library: "RecordList" },
            fills: {
              collection: literal("guides"),
              titleField: { kind: "field-path", path: ["title"] },
              presentation: literal("table"),
              titleLinks: literal(false),
              rowActions: {
                kind: "child-list",
                items: [{ template: { library: "OpenRecordPageAction" }, fills: {} }],
              },
            },
          },
        },
        placement: { kind: "route", routePath: "/guide-index" },
      },
    ]);
    const paths = ((await call(lane, "template_instance_list", {})).instances as { path: string }[])
      .map((row) => row.path)
      .filter((path) => path.startsWith("src/routes/guides"));
    expect(paths).toContain("src/routes/guides/[slug].tsx");
    await seed(lane, "guides", [
      { title: "Getting started", slug: "Start here" },
      { title: "Billing", slug: "billing" },
    ]);
    const heading = async (on: Opened) => on.page.locator("main h1").textContent();
    await onPage(lane, "/guides", async (on) => {
      await on.until(
        "the list links each title by its slug",
        async () =>
          (await count(on, 'main a[href="/guides/start-here"]')) === 1 &&
          (await count(on, 'main a[href="/guides/billing"]')) === 1,
      );
      await on.page.locator('main a[href="/guides/start-here"]').click();
      await on.until(
        "the record page shows Getting started at its slug",
        async () =>
          new URL(on.page.url()).pathname === "/guides/start-here" &&
          (await heading(on)) === "Getting started",
      );
    });
    // A list with plain titles opens each guide from its row menu's Open.
    await onPage(lane, "/guide-index", async (on) => {
      const row = 'main tbody tr:has-text("Billing")';
      await on.until("the list shows its rows", async () => (await count(on, row)) === 1);
      // The row menus' Open anchors are hidden until a menu opens.
      expect(await count(on, "main tbody a:not([hidden])")).toBe(0);
      await on.page.locator(`${row} [data-slot=action-menu] button`).click();
      const open = on.page.getByRole("menuitem", { name: "Open" });
      await on.until("the row menu is open", async () => (await open.count()) === 1);
      await open.click();
      await on.until(
        "Open shows Billing at its slug",
        async () =>
          new URL(on.page.url()).pathname === "/guides/billing" &&
          (await heading(on)) === "Billing",
      );
    });
  }, 600_000);

  // The bakery brief (sweep6 templates-first.bakery): a price declared once with two decimals.
  it("a number field's decimals: the CRUD's list, record page and Edit dialog show 5.20, a field add's decimals reach the list, and a wrong value refuses with the form to send", async () => {
    const { lane } = await stack();
    await write(lane, [
      {
        kind: "assembly.create",
        blueprint: "CRUD",
        params: {
          collection: "bakeryItem",
          fields: [
            { name: "name", type: "text", required: true },
            { name: "price", type: "number", required: true, decimals: 2 },
          ],
          titleField: "name",
        },
        placements: { main: { kind: "route", routePath: "/bakery" } },
      },
    ]);
    await seed(lane, "bakeryItem", [
      { name: "Rye loaf", price: 5.2 },
      { name: "Croissant", price: 5 },
    ]);
    const cells = (on: Opened, name: string) =>
      on.page.locator(`main tbody tr:has-text("${name}") td`).allTextContents();
    await onPage(lane, "/bakery", async (on) => {
      await on.until(
        "the list shows both prices with two decimals",
        async () =>
          (await cells(on, "Rye loaf")).includes("5.20") &&
          (await cells(on, "Croissant")).includes("5.00"),
      );
      await on.goto(
        (await on.page.locator('main tbody a:text-is("Rye loaf")').getAttribute("href"))!,
      );
      await on.until("the record page shows the price with two decimals", async () =>
        (await on.page.locator("main dl dd").allTextContents()).includes("5.20"),
      );
      await on.page.locator('main button:text-is("Edit")').click();
      const price = on.page.locator(DIALOG_FORM).getByLabel("Price", { exact: true });
      await on.until(
        "the Edit dialog's price input shows two decimals",
        async () => (await price.count()) === 1 && (await price.inputValue()) === "5.20",
      );
      // Typed keys stay as typed; Enter submits without a blur and stores the typed number.
      await price.fill("");
      await price.pressSequentially("12.5");
      expect(await price.inputValue()).toBe("12.5");
      await price.press("Enter");
      await on.until("the record page shows the typed price", async () =>
        (await on.page.locator("main dl dd").allTextContents()).includes("12.50"),
      );
    });
    // A field add declares a weight with three decimals: the list's new column shows them.
    await write(lane, [
      {
        kind: "collection.field.add",
        collection: "bakeryItem",
        fields: [{ name: "weight", type: "number", decimals: 3 }],
      },
    ]);
    await seed(lane, "bakeryItem", [{ name: "Bun", price: 1.5, weight: 0.25 }]);
    await onPage(lane, "/bakery", async (on) => {
      await on.until("the bun's row shows its price and weight with their decimals", async () => {
        const bun = await cells(on, "Bun");
        return bun.includes("1.50") && bun.includes("0.250");
      });
    });
    const refused = await call(lane, "application_write", {
      operations: [
        {
          kind: "collection.field.add",
          collection: "bakeryItem",
          fields: [{ name: "discount", type: "number", decimals: 1.5 }],
        },
      ],
    });
    expect(refused.status, JSON.stringify(refused)).toBe("refused");
    expect(refused.diagnostics[0].code, JSON.stringify(refused)).toBe(
      "KST_COLLECTION_FIELD_ADD_REFUSED",
    );
    expect(refused.diagnostics[0].message).toContain(
      'field "discount".decimals must be a whole number from 0 to 10, the digits shown after the decimal point, such as decimals: 2 to show 5.2 as 5.20',
    );
    // An AggregateCard over the price shows its total with the field's decimals.
    await write(lane, [
      {
        kind: "instance.create",
        template: { library: "AggregateCard" },
        fills: {
          collection: literal("bakeryItem"),
          valueField: { kind: "field-path", path: ["price"] },
          label: literal("Takings"),
        },
        placement: { kind: "route", routePath: "/takings" },
      },
    ]);
    await onPage(lane, "/takings", async (on) => {
      // 12.50 + 5.00 + 1.50.
      await on.until("the card shows the total with two decimals", async () =>
        ((await on.page.locator("main").textContent()) ?? "").includes("19.00"),
      );
    });
    // A field add of the declared price with other decimals sets them on the CRUD's lists.
    await write(lane, [
      {
        kind: "collection.field.add",
        collection: "bakeryItem",
        fields: [{ name: "price", type: "number", required: true, decimals: 0 }],
      },
    ]);
    await onPage(lane, "/bakery", async (on) => {
      await on.until("the croissant's price shows no decimals", async () => {
        const croissant = await cells(on, "Croissant");
        return croissant.includes("5") && !croissant.includes("5.00");
      });
    });
    // The field add reaches the card's decimals too; an average keeps up to two digits.
    await write(lane, [
      {
        kind: "instance.create",
        template: { library: "AggregateCard" },
        fills: {
          collection: literal("bakeryItem"),
          valueField: { kind: "field-path", path: ["price"] },
          aggregate: literal("average"),
          label: literal("Average price"),
        },
        placement: { kind: "route", routePath: "/average-price" },
      },
    ]);
    await onPage(lane, "/takings", async (on) => {
      await on.until("the total shows no decimals", async () => {
        const text = (await on.page.locator("main").textContent()) ?? "";
        return text.includes("19") && !text.includes("19.00");
      });
    });
    await onPage(lane, "/average-price", async (on) => {
      // 19 / 3, which decimals 0 alone would show as 6.
      await on.until("the average shows two digits", async () =>
        ((await on.page.locator("main").textContent()) ?? "").includes("6.33"),
      );
    });
  }, 600_000);

  it("a CRUD's filter bar picks two values of a multiple enum and lists exactly the records that hold either", async () => {
    const { lane } = await stack();
    await write(lane, [
      {
        kind: "assembly.create",
        blueprint: "CRUD",
        params: {
          collection: "expense",
          fields: [
            { name: "title", type: "text", required: true },
            { name: "sharedBy", type: "enum", values: ["Ana", "Ben", "Dev"], multiple: true },
          ],
          titleField: "title",
        },
        placements: { main: { kind: "route", routePath: "/expenses" } },
      },
    ]);
    await seed(lane, "expense", [
      { title: "Rent", sharedBy: ["Ana", "Dev"] },
      { title: "Food", sharedBy: ["Ben"] },
      { title: "Gym", sharedBy: ["Dev"] },
      { title: "Taxi" },
    ]);
    await onPage(lane, "/expenses", async (on) => {
      const titles = async () =>
        (await on.page.locator("main tbody tr").allTextContents())
          .map((text) => ["Rent", "Food", "Gym", "Taxi"].find((title) => text.includes(title)))
          .sort();
      await on.until(
        "the list shows four expenses",
        async () => (await count(on, "main tbody tr")) === 4,
      );
      const pill = (value: string) =>
        on.page.locator('[role=group][aria-label="Shared by"] button', { hasText: value });
      await pill("Ana").click();
      await pill("Ben").click();
      await on.until("both picks are in the URL", async () =>
        on.page.url().endsWith("/expenses?sharedBy=Ana&sharedBy=Ben"),
      );
      await on.until(
        "the list shows the records that hold Ana or Ben",
        async () => JSON.stringify(await titles()) === JSON.stringify(["Food", "Rent"]),
      );
    });
  }, 600_000);
});
