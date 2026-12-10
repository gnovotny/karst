/**
 * The catalog list composites' layout and interaction states in Chrome, with the catalog's built
 * stylesheet:
 *
 * - KanbanBoard: five columns share a 1232 px board (the default page's content width) without
 *   scrolling, a card's long unbroken value wraps inside its column, and the columns scroll once
 *   they are at their minimum and wider than the board.
 * - DataTable: long text values narrow before the frame scrolls. The row-action cell, pinned at the
 *   frame's end, shows the hovered row's color: opaque, so the columns under it do not show
 *   through, and tinted once. Its trigger keeps no fill of its own on hover and takes one while its
 *   menu is open. A multiple enum's badges stay on one line in a cell and wrap outside a table.
 * - FilterBar: a hued enum option is one badge-shaped control whose released, hovered and pressed
 *   looks differ, with no fill on the toggle around it. An enum of more than six values is a chip
 *   whose list checks only the picked options and leads a hued one with its dot.
 * - FormMultiCombobox: keyboard picks land as chips in the options' order, the chips row wraps
 *   past one line, and a chip's remove button or Backspace takes a pick out.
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
const composite = (name: string) =>
  JSON.stringify(
    fileURLToPath(new URL(`../../catalog/src/solid/composite/${name}.tsx`, import.meta.url)),
  );

const solid = (path: string) =>
  JSON.stringify(fileURLToPath(new URL(`../../catalog/src/solid/${path}`, import.meta.url)));

const SOURCE = `import { render } from "@solidjs/web";
import { KanbanBoard } from ${composite("kanban-board")};
import { DataTable } from ${composite("data-table")};
import { FilterBar } from ${composite("filter-bar")};
import { ActionMenu, ActionButton } from ${composite("action-menu")};
import { RecordValue } from ${composite("record-value")};
import { FormMultiCombobox } from ${solid("form-inputs.tsx")};
import { createForm, Form, FormischField, v } from ${solid("formisch.ts")};

const statuses = ["Applied", "Interviewing", "Offer", "Rejected", "Withdrawn"];
const hues = ["blue", "green", "amber", "purple", "teal"];
const colors = statuses.map((value, index) => ({ value, color: hues[index] }));
const jobs = [
  {
    id: "a",
    role: "Frontend Developer",
    company: "Example Co",
    status: "Interviewing",
    link: "https://example.com/jobs/frontenddeveloperwithalongpathname",
    notes: "Sample record: first-round call scheduled with the hiring manager.",
  },
  { id: "b", role: "Designer", company: "Acme", status: "Applied", link: "", notes: "" },
];

const tags = ["Food", "Rent", "Utilities", "Internet", "Cleaning", "Transport", "Furniture", "Repairs", "Other"];
const tagForm = createForm({ schema: v.object({ tags: v.array(v.picklist(tags)) }), initialInput: { tags: [] } });
const tagColors = tags.map((value, index) => ({ value, color: hues[index % hues.length] }));
const expenses = [
  { id: "e1", title: "Groceries", tags: tags.slice(0, 7) },
  { id: "e2", title: "Rent", tags: null },
];

render(
  () => (
    <div style="display:grid;gap:24px">
      <div id="board" style="width:1232px">
        <KanbanBoard
          columns={statuses.map((label, index) => ({ id: label, label, color: hues[index] }))}
          data={jobs}
          getRowId={(row) => row.id}
          getColumnId={(row) => row.status}
          titleKey="role"
          fields={[{ key: "link", header: "Link" }, { key: "notes", header: "Notes" }]}
        />
      </div>
      <div id="table" style="width:900px">
        <DataTable
          data={jobs}
          getRowId={(row) => row.id}
          columns={[
            { key: "role", header: "Role" },
            { key: "company", header: "Company" },
            { key: "link", header: "Link" },
            { key: "notes", header: "Notes" },
            {
              key: "id",
              header: "",
              sortable: false,
              cell: (row) => (
                <ActionMenu label={"Actions for " + row.role}>
                  <ActionButton onClick={() => {}}>Open</ActionButton>
                </ActionMenu>
              ),
            },
          ]}
        />
      </div>
      {/* A \`group\` ancestor, as a Sidebar or a hover card has: its hover must not reach the options. */}
      <div id="filters" class="group">
        <FilterBar
          fields={[
            { name: "status", label: "Status", kind: "enum", options: statuses, colors },
            { name: "stage", label: "Stage", kind: "enum", options: ["Lead", "Qualified", "Demo", "Proposal", "Negotiation", "Won", "Lost"], colors: [{ value: "Won", color: "green" }] },
          ]}
          onChange={() => {}}
        />
      </div>
      <div id="sets" style="width:420px">
        <DataTable
          data={expenses}
          getRowId={(row) => row.id}
          colors={tagColors.map((entry) => ({ key: "tags", ...entry }))}
          columns={[{ key: "title", header: "Title" }, { key: "tags", header: "Tags" }]}
        />
      </div>
      <div id="set-value" style="width:160px">
        <RecordValue value={tags.slice(0, 7)} colors={tagColors} />
      </div>
      <div id="multi" style="width:320px">
        <Form of={tagForm} onSubmit={() => {}}>
          <FormischField of={tagForm} path={["tags"]}>
            {(field) => (
              <>
                <FormMultiCombobox field={field} label="Tags" options={tags} optionColors={colors.map((color, index) => ({ value: tags[index], color: color.color }))} />
                <output id="picks">{JSON.stringify(field.input)}</output>
              </>
            )}
          </FormischField>
        </Form>
      </div>
    </div>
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
let script: string;
beforeAll(async () => {
  script = await bundle(SOURCE);
  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
});
afterAll(async () => {
  await browser?.close();
});

async function withPage(run: (page: Page) => Promise<void>) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 1200 } });
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "warning" || message.type() === "error") errors.push(message.text());
    });
    // The dark theme: its `accent` is translucent, which is what layered fills compound.
    await page.setContent(
      `<!doctype html><html class="dark"><head><style>${GENERATED_CATALOG_CANDIDATE_STYLE_CONTRACT.stylesheet.css}</style></head><body class="bg-background text-foreground"><div id="root" style="padding:24px"></div></body></html>`,
    );
    await page.addScriptTag({ content: script });
    await page.waitForSelector("#table tbody tr [data-slot=action-menu] button");
    await page.waitForSelector("#filters [data-slot=filter-badge]");
    // Rows fade in on first render; colors are read once they settle.
    await page.evaluate(() => Promise.all(document.getAnimations().map((each) => each.finished)));
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}

/** A scroller's overflow: how much wider its content is than its box. */
const overflow = (page: Page, selector: string) =>
  page.evaluate((query) => {
    const element = document.querySelector<HTMLElement>(query)!;
    return element.scrollWidth - element.clientWidth;
  }, selector);

/** The rendered color at a point, from a 1 px screenshot. */
async function pixel(page: Page, x: number, y: number): Promise<readonly number[]> {
  const png = await page.screenshot({ clip: { x, y, width: 1, height: 1 }, type: "png" });
  return page.evaluate(
    async (bytes) => {
      const image = await createImageBitmap(
        new Blob([new Uint8Array(bytes)], { type: "image/png" }),
      );
      const canvas = new OffscreenCanvas(1, 1);
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    },
    [...png],
  );
}

const box = (page: Page, selector: string) =>
  page.locator(selector).first().boundingBox() as Promise<{
    x: number;
    y: number;
    width: number;
    height: number;
  }>;

describe("KanbanBoard", () => {
  it("five columns share the default page width without scrolling; past their minimum the board scrolls", async () => {
    await withPage(async (page) => {
      const scroller = "#board [data-slot=kanban-board] > div:has(> [data-column])";
      expect(await overflow(page, scroller)).toBe(0);
      const widths = await page.$$eval("#board [data-column]", (columns) =>
        columns.map((column) => Math.round(column.getBoundingClientRect().width)),
      );
      expect(widths).toHaveLength(5);
      expect(new Set(widths).size).toBe(1);
      // A card's long unbroken link wraps inside its column rather than widening the card.
      expect(
        await page.$$eval("#board [data-column] ul", (lists) =>
          lists.map((list) => list.scrollWidth - list.clientWidth),
        ),
      ).toEqual([0, 0]);
      // Five 14 rem columns and four gaps are 1168 px: a narrower board scrolls.
      await page.evaluate(() => {
        document.getElementById("board")!.style.width = "900px";
      });
      expect(await overflow(page, scroller)).toBeGreaterThan(0);
      const narrowed = await page.$$eval("#board [data-column]", (columns) =>
        columns.map((column) => Math.round(column.getBoundingClientRect().width)),
      );
      expect(narrowed.every((width) => width === 224)).toBe(true);
    });
  });
});

describe("DataTable", () => {
  it("long text values narrow before the frame scrolls", async () => {
    await withPage(async (page) => {
      expect(await overflow(page, "#table div:has(> table)")).toBe(0);
      const cells = await page.$$eval(
        "#table tbody tr:first-child td span[title] > span",
        (spans) =>
          spans.map((span) => ({
            cut: span.scrollWidth > span.clientWidth,
            width: span.getBoundingClientRect().width,
          })),
      );
      // Role, Company, Link, Notes. The short company keeps its text width, under the 6 rem floor
      // (12 characters of a wide font such as DejaVu Sans pass 6 rem, so the value is 10).
      expect(cells[1]).toMatchObject({ cut: false });
      expect(cells[1]!.width).toBeLessThan(96);
      // The long link and notes end in an ellipsis, narrowed below their 20 rem cap but not past 6 rem.
      for (const cell of cells.slice(2)) {
        expect(cell.cut).toBe(true);
        expect(cell.width).toBeGreaterThanOrEqual(96);
        expect(cell.width).toBeLessThan(320);
      }
    });
  });

  it("the pinned row-action cell shows the hovered row's color, tinted once and opaque", async () => {
    await withPage(async (page) => {
      // Scroll the frame so the Notes text runs under the pinned cell.
      await page.evaluate(() => {
        document.getElementById("table")!.style.width = "600px";
      });
      const row = "#table tbody tr:first-child";
      const pinned = `${row} td:has([data-slot=action-menu])`;
      await page.hover(`${row} td:first-child`);
      // Opaque: its own color has no transparency, so the Notes text under it stays hidden.
      const own = await page
        .locator(pinned)
        .evaluate((cell) => getComputedStyle(cell).backgroundColor);
      expect(own).not.toBe("rgba(0, 0, 0, 0)");
      expect(own.includes("/")).toBe(false);
      // Tinted once: a point in the pinned cell clear of its trigger renders as the row's first
      // cell. The cell's accent layer is an image, rasterized at 8 bits before it is blended, so a
      // channel may round one level off; a second accent layer would add about 14.
      const cell = await box(page, pinned);
      const first = await box(page, `${row} td:first-child`);
      const inCell = await pixel(page, cell.x + 2, cell.y + cell.height / 2);
      const inRow = await pixel(page, first.x + 2, first.y + 2);
      expect(inCell.map((channel, index) => Math.abs(channel - inRow[index]!))).toSatisfy(
        (deltas: readonly number[]) => deltas.every((delta) => delta <= 2),
      );
    });
  });

  it("the row-action trigger takes no fill on hover and one while its menu is open", async () => {
    await withPage(async (page) => {
      const trigger = page.locator("#table tbody tr:first-child [data-slot=action-menu] button");
      const fill = () => trigger.evaluate((button) => getComputedStyle(button).backgroundColor);
      await trigger.hover();
      expect(await fill()).toBe("rgba(0, 0, 0, 0)");
      await trigger.click();
      await expect.poll(() => trigger.getAttribute("aria-expanded")).toBe("true");
      // Off the trigger, so the fill is the open menu's and not a hover's.
      await page.mouse.move(0, 0);
      expect(await fill()).not.toBe("rgba(0, 0, 0, 0)");
    });
  });

  it("a multiple enum's badges stay on one line in a cell, cut at its width, and wrap elsewhere", async () => {
    await withPage(async (page) => {
      const row = "#sets [data-slot=record-value-badges]";
      const badge = await box(page, `${row} > *`);
      // One line: the row is one badge high, its seven badges cut by the cell's 20 rem cap.
      expect((await box(page, row)).height).toBe(badge.height);
      expect(
        await page
          .locator("#sets tbody tr:first-child td:last-child span[title] > span")
          .evaluate((span) => span.scrollWidth > span.clientWidth),
      ).toBe(true);
      // Outside a table the badges wrap inside their box.
      const wrapped = await box(page, "#set-value [data-slot=record-value-badges]");
      expect(wrapped.height).toBeGreaterThan(badge.height * 2);
      expect(wrapped.width).toBeLessThanOrEqual(160);
    });
  });
});

describe("FilterBar", () => {
  it("a hued option is one badge-shaped control whose released, hovered and pressed looks differ", async () => {
    await withPage(async (page) => {
      const item = page.locator('#filters [role=group] button:has-text("Interviewing")');
      const badge = item.locator("[data-slot=filter-badge]");
      const look = () =>
        badge.evaluate((element) => {
          const style = getComputedStyle(element);
          return `${style.backgroundColor} ${style.borderColor} ${style.color}`;
        });
      const toggleFill = () => item.evaluate((button) => getComputedStyle(button).backgroundColor);
      const sizes = async () => [await item.boundingBox(), await badge.boundingBox()];

      // Hovering the `group` ancestor, off the option, leaves it released.
      await page.mouse.move(0, 0);
      const released = await look();
      await page.hover("#filters [data-filter-field=status] > span");
      expect(await look()).toBe(released);
      await page.mouse.move(0, 0);
      const [releasedItem, releasedBadge] = await sizes();
      // The toggle is the badge's own box: no padding or border of its own.
      expect(releasedItem).toEqual(releasedBadge);

      await item.hover();
      const hovered = await look();
      expect(await toggleFill()).toBe("rgba(0, 0, 0, 0)");

      await item.click();
      await expect.poll(() => item.getAttribute("aria-pressed")).toBe("true");
      await page.mouse.move(0, 0);
      const pressed = await look();
      expect(await toggleFill()).toBe("rgba(0, 0, 0, 0)");
      const [pressedItem] = await sizes();

      expect(new Set([released, hovered, pressed]).size).toBe(3);
      // Pressing keeps the control's size, so the row does not reflow.
      expect([pressedItem!.width, pressedItem!.height]).toEqual([
        releasedItem!.width,
        releasedItem!.height,
      ]);
    });
  });

  it("a long enum's chip lists its values, checking only the picked ones", async () => {
    await withPage(async (page) => {
      await page.click('#filters button[data-filter-field="stage"]');
      const panel = page.locator('[data-filter-panel="stage"]');
      await panel.waitFor();
      const won = panel.locator('[role=group] button:has-text("Won")');
      const check = (option: typeof won) =>
        option
          .locator("svg")
          .last()
          .evaluate((icon) => getComputedStyle(icon).opacity);
      expect(await check(won)).toBe("0");
      await won.click();
      await expect.poll(() => won.getAttribute("aria-pressed")).toBe("true");
      expect(await check(won)).toBe("1");
      expect(await check(panel.locator('[role=group] button:has-text("Lost")'))).toBe("0");
      // The hued value's dot is drawn in its hue.
      const dot = await won
        .locator("span[aria-hidden=true]")
        .evaluate((element) => getComputedStyle(element).backgroundColor);
      expect(dot).not.toBe("rgba(0, 0, 0, 0)");
      await expect
        .poll(() => page.locator('#filters button[data-filter-field="stage"]').textContent())
        .toContain("Stage: Won");
    });
  });
});

describe("FormMultiCombobox", () => {
  it("keyboard picks become chips in the options' order; a chip's button or Backspace removes one", async () => {
    await withPage(async (page) => {
      const input = page.locator("#multi input[role=combobox]");
      const picks = async () => JSON.parse((await page.textContent("#picks"))!) as string[];
      const chips = () => page.locator("#multi [data-slot=combobox-chip]").allTextContents();
      const control = "#multi div:has(> div > input[role=combobox])";
      expect(await chips()).toEqual([]);
      const empty = await box(page, control);
      await input.focus();
      // Opening highlights the first option; the second is Rent.
      await page.keyboard.press("ArrowDown");
      await page.waitForSelector("[role=option]");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await expect.poll(picks).toEqual(["Rent"]);
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("Enter");
      await expect.poll(picks).toEqual(["Food", "Rent"]);
      expect(await chips()).toEqual(["Food", "Rent"]);
      // A picked chip wears its option's hue (Food's is blue), shows its remove button whole and
      // draws the button's x in its own text colour.
      const food = page.locator("#multi [data-slot=combobox-chip]").first();
      expect(await food.getAttribute("class")).toContain("bg-tag-blue");
      expect(await food.evaluate((chip) => getComputedStyle(chip).overflow)).toBe("visible");
      expect(
        await food.evaluate(
          (chip) =>
            getComputedStyle(chip.querySelector("[data-slot=combobox-chip-remove]")!).color ===
            getComputedStyle(chip).color,
        ),
      ).toBe(true);

      // More picks wrap the chips row onto a second line; the control grows with it. The highlight
      // is on Food, and Enter on a picked option unpicks it, so step past Rent first.
      for (const key of [
        "ArrowDown",
        "ArrowDown",
        "Enter",
        "ArrowDown",
        "Enter",
        "ArrowDown",
        "Enter",
      ])
        await page.keyboard.press(key);
      await expect.poll(async () => (await picks()).length).toBe(5);
      expect((await box(page, control)).height).toBeGreaterThan(empty.height);
      expect(await overflow(page, control)).toBe(0);

      await page.keyboard.press("Escape");
      await page.click('#multi button[aria-label="Remove Food"]');
      await expect.poll(picks).not.toContain("Food");
      expect(await chips()).not.toContain("Food");
      const before = await picks();
      await input.focus();
      await page.keyboard.press("Backspace");
      await expect.poll(picks).toEqual(before.slice(0, -1));
    });
  });
});
