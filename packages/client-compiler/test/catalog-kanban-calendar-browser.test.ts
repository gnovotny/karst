/**
 * The catalog KanbanBoard and EventCalendar in Chrome, with the catalog's built stylesheet. A card
 * moves to another column with the keyboard (the mouse drag is the program-templates journey's),
 * stays there while the update is pending and through refetches that still have the old column, and
 * goes back with an alert when the update fails; a synchronous update settles at once. A long column grows and
 * the page scrolls, the other columns stretching to its height. The calendar's layout follows its container: seven columns with event times when
 * wide, titles without times when the cells narrow, and a list of the month's own days when narrow.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { GENERATED_CATALOG_CANDIDATE_STYLE_CONTRACT } from "../../style-engine/src/catalog-style-contract.gen";
import { nativeUiBackendTransform } from "../src/compile/jsx-backend";
import { solidForkEsbuild } from "./solid-fork-esbuild";

const HERE = fileURLToPath(new URL("../", import.meta.url));
const BOARD = fileURLToPath(
  new URL("../../catalog/src/solid/composite/kanban-board.tsx", import.meta.url),
);
const CALENDAR = fileURLToPath(
  new URL("../../catalog/src/solid/composite/event-calendar.tsx", import.meta.url),
);

// The host keeps the rows; each move waits for the test to settle it, as a server update would, or
// with \`__sync\` writes the rows at once and returns nothing.
const BOARD_SOURCE = `import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { KanbanBoard } from ${JSON.stringify(BOARD)};
const [rows, setRows] = createSignal([
  { id: "a", title: "Write brief", status: "todo" },
  { id: "c", title: "Plan sprint", status: "todo" },
  { id: "b", title: "Ship", status: "done" },
]);
globalThis.__moves = [];
globalThis.__addCards = (count) =>
  setRows([...rows(), ...Array.from({ length: count }, (_, index) => ({ id: "n" + index, title: "Card " + index, status: "todo" }))]);
globalThis.__refetch = (changes) =>
  setRows(rows().map((row) => (row.id in (changes ?? {}) ? { ...row, status: changes[row.id] } : { ...row })));
const columns = [
  { id: "todo", label: "To do", color: "blue" },
  { id: "done", label: "Done", color: "green" },
];
render(
  () => (
    <KanbanBoard
      columns={columns}
      data={rows()}
      getRowId={(row) => row.id}
      getColumnId={(row) => row.status}
      titleKey="title"
      content={(row) => <button type="button" onClick={() => globalThis.__moves.push("open " + row.id)}>Open</button>}
      onMove={(id, column) => {
        globalThis.__moves.push(id + " -> " + column);
        if (globalThis.__sync) return void globalThis.__refetch({ [id]: column });
        return new Promise((resolve, reject) => {
          globalThis.__settle = (error) => (error ? reject(new Error(error)) : resolve());
        });
      }}
    />
  ),
  document.getElementById("root"),
);
// A second board, gone before its first frame.
globalThis.__mountAndDispose = () => {
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(
    () => <KanbanBoard columns={columns} data={rows()} getRowId={(row) => row.id} getColumnId={(row) => row.status} titleKey="title" onMove={() => {}} />,
    host,
  );
  flush();
  dispose();
  host.remove();
};`;

const CALENDAR_SOURCE = `import { render } from "@solidjs/web";
import { EventCalendar } from ${JSON.stringify(CALENDAR)};
const at = (day, hour) => new Date(\`2026-11-\${day}T\${hour}:00\`);
const meetings = [
  { id: "m1", title: "Kickoff with the whole team", at: at("02", "09:30") },
  { id: "m2", title: "Standup", at: at("16", "09:00") },
  { id: "m3", title: "Customer call", at: at("16", "11:00") },
  { id: "m4", title: "Retro", at: at("16", "16:00") },
  { id: "m5", title: "Drinks", at: at("16", "18:30") },
];
render(
  () => (
    <EventCalendar
      data={meetings}
      getRowId={(row) => row.id}
      dateKey="at"
      titleKey="title"
      initialDate="2026-11"
      onOpen={() => {}}
    />
  ),
  document.getElementById("root"),
);`;

/** Catalog `.tsx` and Kobalte's `.jsx` through the native client backend, as an app's are. */
const nativeDom: Plugin = {
  name: "catalog-native-dom",
  setup(api) {
    api.onLoad(
      { filter: /(\/packages\/catalog\/src\/.*\.tsx|\/node_modules\/.*\.jsx)$/ },
      async (args) => ({
        contents: await nativeUiBackendTransform(
          await readFile(args.path, "utf8"),
          args.path,
          "dom",
        ),
        loader: "js",
        resolveDir: args.path.replace(/\/[^/]*$/u, ""),
      }),
    );
  },
};

async function bundle(source: string) {
  const fork = solidForkEsbuild("client");
  const built = await build({
    stdin: {
      contents: await nativeUiBackendTransform(source, "fixture.tsx", "dom"),
      resolveDir: HERE,
      sourcefile: "fixture.js",
      loader: "js",
    },
    bundle: true,
    write: false,
    logLevel: "silent",
    platform: "browser",
    format: "iife",
    conditions: ["solid", "browser", "import"],
    ...fork,
    plugins: [nativeDom, ...fork.plugins],
    define: { ...fork.define, __DEV__: "true", __OBSERVE__: "true" },
  });
  return new TextDecoder().decode(built.outputFiles[0]!.contents);
}

let browser: Browser;
let boardScript: string;
let calendarScript: string;
beforeAll(async () => {
  [boardScript, calendarScript] = await Promise.all([
    bundle(BOARD_SOURCE),
    bundle(CALENDAR_SOURCE),
  ]);
  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
});
afterAll(async () => {
  await browser?.close();
});

async function withPage(script: string, ready: string, run: (page: Page) => Promise<void>) {
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "warning" || message.type() === "error") errors.push(message.text());
    });
    // The calendar's today; the board's drop keeps a running clock.
    if (script === calendarScript) await page.clock.setFixedTime(new Date("2026-11-16T12:00:00"));
    await page.setContent(
      `<!doctype html><html><head><style>${GENERATED_CATALOG_CANDIDATE_STYLE_CONTRACT.stylesheet.css}</style></head><body><div id="root" style="padding:24px"></div></body></html>`,
    );
    await page.addScriptTag({ content: script });
    await page.waitForSelector(ready);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}

// The Accessibility plugin marks the handles a frame after mount.
const withBoard = (run: (page: Page) => Promise<void>) =>
  withPage(boardScript, '[data-card="a"] [data-card-handle][aria-roledescription]', run);

const column = (page: Page, id: string) =>
  page.evaluate(
    (selector) =>
      [...document.querySelectorAll<HTMLElement>(selector)].map((card) => card.dataset.card),
    `[data-column="${id}"] [data-card]`,
  );
const moves = (page: Page) =>
  page.evaluate(() => (globalThis as unknown as { __moves: string[] }).__moves);
const settle = (page: Page, error?: string) =>
  page.evaluate(
    (message) =>
      (globalThis as unknown as { __settle: (error?: string) => void }).__settle(message),
    error,
  );
const refetch = (page: Page, changes?: Record<string, string>) =>
  page.evaluate(
    (next) =>
      (
        globalThis as unknown as { __refetch: (changes?: Record<string, string>) => void }
      ).__refetch(next),
    changes,
  );

/** Moves a card one column right with the keyboard: Space picks it up, ArrowRight, Space drops. */
async function keyboardMove(page: Page, card: string, to: string) {
  await page.locator(`[data-card="${card}"] [data-card-handle]`).focus();
  await page.keyboard.press("Space");
  await page.waitForSelector("[data-dnd-dragging]");
  await page.keyboard.press("ArrowRight");
  await page.waitForSelector(`[data-column="${to}"] [data-card="${card}"]`);
  await page.keyboard.press("Space");
  await dropped(page);
}

/** Waits out the drop animation, which shows a placeholder where the card was. */
const dropped = (page: Page) =>
  page.waitForFunction(
    () =>
      !document.querySelector("[data-dnd-placeholder], [data-dnd-dropping], [data-dnd-dragging]"),
  );

describe("catalog KanbanBoard in Chrome", () => {
  it("a board disposed before its first frame leaves no a11y nodes behind", async () => {
    await withBoard(async (page) => {
      const nodes = () => page.evaluate(() => document.querySelectorAll('[id^="dnd-kit-"]').length);
      expect(await nodes()).toBe(2);
      await page.evaluate(async () => {
        (globalThis as unknown as { __mountAndDispose: () => void }).__mountAndDispose();
        for (let frame = 0; frame < 2; frame++)
          await new Promise((resolve) => requestAnimationFrame(resolve));
      });
      expect(await nodes()).toBe(2);
    });
  });

  it("grows a column with its cards: the page scrolls, not the column", async () => {
    await withBoard(async (page) => {
      await page.evaluate(() =>
        (globalThis as unknown as { __addCards: (count: number) => void }).__addCards(30),
      );
      await page.waitForSelector('[data-column="todo"] [data-card="n29"]');
      const sizes = await page.evaluate(() => {
        const list = document.querySelector<HTMLElement>('[data-column="todo"] ul')!;
        const height = (id: string) =>
          document.querySelector<HTMLElement>(`[data-column="${id}"]`)!.getBoundingClientRect()
            .height;
        return {
          listScrolls: list.scrollHeight > list.clientHeight,
          todo: height("todo"),
          done: height("done"),
          page: document.documentElement.scrollHeight,
          viewport: innerHeight,
        };
      });
      expect(sizes.listScrolls).toBe(false);
      expect(sizes.todo).toBeGreaterThan(sizes.viewport);
      expect(sizes.page).toBeGreaterThan(sizes.viewport);
      // The short column stretches to the tall one's height, so a drop lands anywhere beside it.
      expect(sizes.done).toBe(sizes.todo);
    });
  });

  it("holds a moved card through a pending update and stale refetches", async () => {
    await withBoard(async (page) => {
      await keyboardMove(page, "a", "done");
      expect(await moves(page)).toEqual(["a -> done"]);
      // Cards keep the order of the rows.
      expect(await column(page, "done")).toEqual(["a", "b"]);
      // A refetch that lands before the update still has the old column: the card stays.
      await refetch(page);
      await page.waitForTimeout(50);
      expect(await column(page, "done")).toEqual(["a", "b"]);
      expect(await column(page, "todo")).toEqual(["c"]);
      // The update lands; a refetch sent before it still has the old column: the card stays.
      await settle(page);
      await refetch(page);
      await page.waitForTimeout(50);
      expect(await column(page, "done")).toEqual(["a", "b"]);
      // The refetch after the update has the new column.
      await refetch(page, { a: "done" });
      await page.waitForTimeout(50);
      expect(await column(page, "done")).toEqual(["a", "b"]);
      expect(await page.locator('[data-column="done"] h2').textContent()).toBe("Done2");
      // The card's content takes its own click, not a drag.
      await page.locator('[data-card="c"]').getByRole("button", { name: "Open" }).click();
      expect(await moves(page)).toEqual(["a -> done", "open c"]);
    });
  });

  it("moves a card back from its menu after the update lands but before the rows show it", async () => {
    await withBoard(async (page) => {
      await keyboardMove(page, "a", "done");
      await settle(page);
      // The rows still have the old column; the menu offers the column the card left.
      await page.getByRole("button", { name: "Actions for Write brief" }).click();
      await page.getByRole("menuitem", { name: "Move to To do" }).click();
      expect(await moves(page)).toEqual(["a -> done", "a -> todo"]);
      await page.waitForFunction(() =>
        document.querySelector('[data-column="todo"] [data-card="a"]'),
      );
      await settle(page);
      await refetch(page);
      await page.waitForTimeout(50);
      expect(await column(page, "todo")).toEqual(["a", "c"]);
    });
  });

  it("settles a synchronous update at once: the rows place the card from then on", async () => {
    await withBoard(async (page) => {
      await page.evaluate(() => ((globalThis as unknown as { __sync: boolean }).__sync = true));
      await keyboardMove(page, "a", "done");
      expect(await moves(page)).toEqual(["a -> done"]);
      expect(await column(page, "done")).toEqual(["a", "b"]);
      // Someone moves it back: the board follows the rows instead of holding the move.
      await refetch(page, { a: "todo" });
      await page.waitForFunction(() =>
        document.querySelector('[data-column="todo"] [data-card="a"]'),
      );
      expect(await column(page, "done")).toEqual(["b"]);
    });
  });

  it("puts the card back and shows an alert when the update fails", async () => {
    await withBoard(async (page) => {
      await keyboardMove(page, "c", "done");
      expect(await column(page, "done")).toEqual(["c", "b"]);
      await settle(page, "Only the owner can close a task.");
      await page.waitForSelector('[role="alert"]');
      expect(await page.locator('[role="alert"]').textContent()).toContain(
        "Plan sprint could not move to Done: Only the owner can close a task.",
      );
      expect(await column(page, "todo")).toEqual(["a", "c"]);
      expect(await column(page, "done")).toEqual(["b"]);
    });
  });

  it("moves a card with the keyboard and announces each step", async () => {
    await withBoard(async (page) => {
      // The live region says it; dragover announcements wait out a 500 ms debounce.
      const announced = (text: string) =>
        page.waitForFunction(
          (expected) => document.querySelector("[aria-live]")?.textContent?.includes(expected),
          text,
          { timeout: 3000 },
        );
      await page.locator('[data-card="a"] [data-card-handle]').focus();
      await page.keyboard.press("Space");
      await announced("Picked up Write brief.");
      await page.keyboard.press("ArrowRight");
      await announced("Write brief is over Done.");
      await page.keyboard.press("Space");
      await dropped(page);
      await announced("Write brief dropped in Done.");
      expect(await moves(page)).toEqual(["a -> done"]);
      expect(await column(page, "done")).toEqual(["a", "b"]);
      // Focus stays on the moved card.
      expect(
        await page.evaluate(
          () => (document.activeElement?.closest("[data-card]") as HTMLElement)?.dataset.card,
        ),
      ).toBe("a");
      // Escape cancels a pick-up: nothing moves.
      await page.locator('[data-card="c"] [data-card-handle]').focus();
      await page.keyboard.press("Space");
      await announced("Picked up Plan sprint.");
      await page.keyboard.press("ArrowRight");
      await announced("Plan sprint is over Done.");
      await page.keyboard.press("Escape");
      await dropped(page);
      await announced("Move cancelled. Plan sprint is back in place.");
      expect(await moves(page)).toEqual(["a -> done"]);
      expect(await column(page, "todo")).toEqual(["c"]);
    });
  });
});

describe("catalog EventCalendar in Chrome", () => {
  /** The calendar at a root width: its columns, and per event whether the time and title show. */
  async function layout(page: Page, width: string) {
    await page.evaluate((value) => {
      document.getElementById("root")!.style.width = value;
    }, width);
    return page.evaluate(() => {
      const shown = (element: Element | null) =>
        element !== null && getComputedStyle(element).display !== "none";
      const list = document.querySelector("ol")!;
      const chip = document.querySelector('[data-event="m1"]')!;
      const [, time, title] = [...chip.children];
      return {
        columns: getComputedStyle(list).gridTemplateColumns.split(" ").length,
        weekdays: shown(list.previousElementSibling),
        outsideDay: shown(document.querySelector('[data-day="2026-10-26"]')),
        time: shown(time!),
        titleWidth: Math.round(title!.getBoundingClientRect().width),
      };
    });
  }

  it("shows times when wide, keeps titles when cells narrow, and lists days when narrow", async () => {
    await withPage(calendarScript, '[data-event="m1"]', async (page) => {
      const wide = await layout(page, "84rem");
      expect(wide).toMatchObject({ columns: 7, weekdays: true, outsideDay: true, time: true });
      const medium = await layout(page, "70rem");
      expect(medium).toMatchObject({ columns: 7, weekdays: true, outsideDay: true, time: false });
      // The title keeps the cell's width instead of losing it to the time.
      expect(medium.titleWidth).toBeGreaterThan(40);
      const narrow = await layout(page, "30rem");
      expect(narrow).toMatchObject({ columns: 1, weekdays: false, outsideDay: false, time: true });
      expect(narrow.titleWidth).toBeGreaterThan(100);
    });
  });

  it("lists a busy day's other events in a popover", async () => {
    await withPage(calendarScript, '[data-event="m1"]', async (page) => {
      await page
        .getByRole("button", { name: "+1 more: all 4 events on Monday, November 16" })
        .click();
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      expect(await dialog.locator("[data-event]").evaluateAll((events) => events.length)).toBe(4);
      expect(await dialog.getByText("Monday, November 16").count()).toBe(1);
    });
  });
});
