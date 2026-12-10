/**
 * The composer's `contenteditable` editor (`composer-editor.ts`) in Chrome, which jsdom cannot
 * stand in for: it has no editing commands, no IME and no native selection moves. Typing through
 * `beforeinput`, Enter and Shift+Enter, a chip inserted over `@query` and removed whole by
 * Backspace or Delete, the editor's own undo and redo, a draft shown from outside as one undo step
 * at the caret `land` set (prompt recall), an IME composition (one step, an external
 * draft deferred until it ends), paste of plain text, copy of chips as spellings, and a typed
 * U+FFFC that never makes a chip. The modules run unbundled: Node strips their types.
 */
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const ORIGIN = "http://composer.test";
const MODULES = ["composer-editor", "composer-dom", "composer-draft", "chat-references"];
const M = "￼";

const PAGE = `<!doctype html><html><head><style>
  #editor { white-space: pre-wrap; min-height: 40px; border: 1px solid #888; font: 14px sans-serif; }
  [data-chat-chip] { background: #ddd; border-radius: 4px; padding: 0 4px; }
</style></head><body>
<div id="editor" contenteditable="true" role="textbox"></div>
<script type="module">
  import { createComposerEditor } from "./composer-editor";
  import { registerChip } from "./composer-dom";
  const element = document.getElementById("editor");
  const changes = [];
  const chip = (pick) => {
    const made = document.createElement("span");
    made.textContent = pick.name;
    registerChip(made, pick);
    return made;
  };
  globalThis.composer = createComposerEditor(element, {
    chip,
    change: (draft, kind) =>
      changes.push({ text: draft.text, picks: draft.picks.map((pick) => pick.name), kind }),
    submit: () => (globalThis.submitted = (globalThis.submitted ?? 0) + 1),
    disabled: () => false,
  });
  globalThis.changes = changes;
  globalThis.pick = (name) => ({ kind: "catalog", name });
  globalThis.ready = true;
</script></body></html>`;

let browser: Browser;
let page: Page;
const sources = new Map<string, string>();

beforeAll(async () => {
  for (const name of MODULES)
    sources.set(
      name,
      stripTypeScriptTypes(await readFile(`${SRC}${name}.ts`, "utf8"), { mode: "strip" }),
    );
  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
});
afterAll(async () => {
  await browser?.close();
});
beforeEach(async () => {
  await page?.context().close();
  const context = await browser.newContext({ viewport: { width: 600, height: 300 } });
  page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route(`${ORIGIN}/**`, async (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    if (name === "") return route.fulfill({ contentType: "text/html", body: PAGE });
    const body = sources.get(name);
    return body === undefined
      ? route.fulfill({ status: 404, body: name })
      : route.fulfill({ contentType: "text/javascript", body });
  });
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => (globalThis as { ready?: boolean }).ready === true);
  expect(errors).toEqual([]);
  await page.click("#editor");
});

type Change = { readonly text: string; readonly picks: readonly string[]; readonly kind: string };
const last = (): Promise<Change | undefined> =>
  page.evaluate(() => (globalThis as unknown as { changes: Change[] }).changes.at(-1));
const text = async (): Promise<string> => (await last())?.text ?? "";
const run = <T>(script: string): Promise<T> => page.evaluate(script) as Promise<T>;
const insertChip = (name: string): Promise<void> =>
  run(`(() => {
    const at = composer.mention();
    composer.replaceWithChips(at.start, at.end, [pick(${JSON.stringify(name)})]);
  })()`);

describe("the composer editor in Chrome", () => {
  it("types through beforeinput, one change a key; Enter submits, Shift+Enter breaks the line", async () => {
    await page.keyboard.type("hello world");
    expect(await text()).toBe("hello world");
    expect(await run<number>("changes.length")).toBe(11);
    expect(await run<string[]>("changes.map((c) => c.kind)")).toEqual([
      ...Array(5).fill("word"),
      "other",
      ...Array(5).fill("word"),
    ]);
    await page.keyboard.press("Enter");
    expect(await run<number>("globalThis.submitted ?? 0")).toBe(1);
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("x");
    expect(await text()).toBe("hello world\nx");
    expect(await run<number>("globalThis.submitted ?? 0")).toBe(1);
  });

  it("an edit past the editor's height scrolls the caret into view, clear of its scroll padding", async () => {
    // As the composer card: a capped height and a bottom scroll padding the control row covers.
    await run(`(() => {
      const style = document.getElementById("editor").style;
      style.maxHeight = "80px";
      style.overflowY = "auto";
      style.paddingBottom = "24px";
      style.scrollPaddingBottom = "24px";
    })()`);
    const caretClear = (): Promise<boolean> =>
      run(`(() => {
        const editor = document.getElementById("editor");
        const range = getSelection().getRangeAt(0).cloneRange();
        const box = editor.getBoundingClientRect();
        const marker = document.createElement("span");
        marker.textContent = "\u200b";
        range.insertNode(marker);
        const caret = marker.getBoundingClientRect();
        marker.remove();
        const viewBottom = box.top + editor.clientTop + editor.clientHeight - 24;
        return caret.top >= box.top && caret.bottom <= viewBottom + 1;
      })()`);
    for (let line = 0; line < 8; line += 1) {
      await page.keyboard.type(`line ${String(line)}`);
      await page.keyboard.press("Shift+Enter");
      expect(await caretClear()).toBe(true);
    }
    await page.keyboard.type("end");
    expect(await caretClear()).toBe(true);
    // An edit near the top, scrolled down: the view goes back up to the caret.
    await run(`composer.focus(3)`);
    await run(`document.getElementById("editor").scrollTop = 10000`);
    await page.keyboard.type("x");
    expect(await caretClear()).toBe(true);
  });

  it("line breaks at the draft's end keep the last line visible, and the caret after them", async () => {
    const lastNode = (): Promise<string | undefined> =>
      run(`document.getElementById("editor").lastChild?.nodeName`);
    await page.keyboard.type("a");
    await page.keyboard.press("Shift+Enter");
    expect(await text()).toBe("a\n");
    expect(await lastNode()).toBe("BR");
    expect(await run<number | null>("composer.savedCaret()")).toBe(2);
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("b");
    expect(await text()).toBe("a\n\nb");
    // A pasted text ending in a line break, at the end, brings its visible last line too.
    await run(`(() => {
      const data = new DataTransfer();
      data.setData("text/plain", "c\\n");
      document.getElementById("editor").dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    })()`);
    expect(await text()).toBe("a\n\nbc\n");
    expect(await lastNode()).toBe("BR");
    expect(await run<number | null>("composer.savedCaret()")).toBe(6);
    // Typing in the middle: the caret maps through the line breaks.
    await run(`composer.focus(2)`);
    await page.keyboard.type("x");
    expect(await text()).toBe("a\nx\nbc\n");
  });

  it("a native delete leaves no closing <br> behind a draft that ends in no line break", async () => {
    const breaks = (): Promise<number> =>
      run(`document.getElementById("editor").querySelectorAll("br").length`);
    await page.keyboard.type("@Bu");
    await insertChip("Button");
    await page.keyboard.press("Shift+Enter");
    expect(await text()).toBe(`${M} \n`);
    expect(await breaks()).toBe(1);
    await page.keyboard.press("Backspace");
    expect(await text()).toBe(`${M} `);
    expect(await breaks()).toBe(0);
    await page.keyboard.press("Backspace");
    expect(await text()).toBe(M);
    expect(await breaks()).toBe(0);
    await page.keyboard.type("y");
    expect(await text()).toBe(`${M}y`);
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    expect(await text()).toBe("");
  });

  it("inserts a chip over @query; Backspace after it and Delete before it remove it whole", async () => {
    await page.keyboard.type("use @bu");
    expect(await run("composer.mention()")).toEqual({ start: 4, end: 7, query: "bu" });
    await insertChip("Button");
    expect(await last()).toMatchObject({ text: `use ${M} `, picks: ["Button"] });
    await page.keyboard.type("now");
    expect(await last()).toMatchObject({ text: `use ${M} now`, picks: ["Button"] });
    for (let key = 0; key < 4; key += 1) await page.keyboard.press("Backspace");
    expect(await last()).toMatchObject({ text: `use ${M}`, picks: ["Button"] });
    await page.keyboard.press("Backspace");
    expect(await last()).toMatchObject({ text: "use ", picks: [] });
    // Delete with the chip after the caret.
    await page.keyboard.type("@c");
    await insertChip("Card");
    await page.keyboard.type("x");
    await run(`composer.focus(4)`);
    await page.keyboard.press("Delete");
    // One of the spaces on both sides of the chip goes with it.
    expect(await last()).toMatchObject({ text: "use x", picks: [] });
  });

  it("undoes by its own stack, a typed word at a time and a chip removal whole; redo returns", async () => {
    await page.keyboard.type("use @b");
    await insertChip("Button");
    await page.keyboard.type("now");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    expect(await last()).toMatchObject({ text: "use ", picks: [] });
    await page.keyboard.press("Control+z");
    expect(await last()).toMatchObject({ text: `use ${M}`, picks: ["Button"] });
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    expect(await last()).toMatchObject({ text: `use ${M} now`, picks: ["Button"] });
    await page.keyboard.press("Control+z");
    expect(await last()).toMatchObject({ text: `use ${M} `, picks: ["Button"] });
    await page.keyboard.press("Control+z");
    expect(await last()).toMatchObject({ text: "use @b", picks: [] });
    // The chip element comes back as the same pick's chip, and redo puts it in again.
    await page.keyboard.press("Control+Shift+z");
    expect(await last()).toMatchObject({ text: `use ${M} `, picks: ["Button"] });
    expect(await page.locator("#editor [data-chat-chip]").count()).toBe(1);
    // Typing after an undo forgets redo.
    await page.keyboard.type("z");
    await page.keyboard.press("Control+Shift+z");
    expect(await text()).toBe(`use ${M} z`);
  });

  it("a draft shown from outside lands its caret and is one undo step (prompt recall)", async () => {
    await page.keyboard.type("my draft");
    await run(`composer.land(0)`);
    await run(`composer.show({ text: "an earlier message", picks: [] }, false)`);
    expect(await page.locator("#editor").textContent()).toBe("an earlier message");
    expect(await run<number | null>("composer.savedCaret()")).toBe(0);
    await page.keyboard.press("Control+z");
    expect(await text()).toBe("my draft");
  });

  it("an IME composition is one change and one undo step; an external draft waits until it ends", async () => {
    await page.keyboard.type("say ");
    const cdp = await page.context().newCDPSession(page);
    const before = await run<number>("changes.length");
    await cdp.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });
    await cdp.send("Input.imeSetComposition", { text: "にほ", selectionStart: 2, selectionEnd: 2 });
    expect(await run<boolean>("composer.composing()")).toBe(true);
    // A draft written elsewhere meanwhile is not shown into the composition.
    await run(`composer.show({ text: "say 日本 too", picks: [] }, false)`);
    expect(await page.locator("#editor").textContent()).toContain("にほ");
    await cdp.send("Input.insertText", { text: "日本" });
    expect(await run<boolean>("composer.composing()")).toBe(false);
    await expect.poll(() => page.locator("#editor").textContent()).toBe("say 日本 too");
    const kinds = await run<string[]>(`changes.slice(${String(before)}).map((c) => c.text)`);
    expect(kinds.filter((value) => value.includes("日本"))).toHaveLength(1);
    expect(kinds.at(-1)).toBe("say 日本");
    await page.keyboard.press("Control+z");
    expect(await text()).toBe("say 日本");
    await page.keyboard.press("Control+z");
    expect(await text()).toBe("say ");
  });

  it("pastes plain text only, line ends normalised, a pasted U+FFFC dropped; copy writes chips as spellings", async () => {
    await page.keyboard.type("@b");
    await insertChip("Button");
    await run(`(() => {
      const data = new DataTransfer();
      data.setData("text/plain", "one\\r\\ntwo${M}three");
      data.setData("text/html", "<b>bold</b>");
      document.getElementById("editor").dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    })()`);
    expect(await last()).toMatchObject({ text: `${M} one\ntwothree`, picks: ["Button"] });
    expect(await page.locator("#editor b").count()).toBe(0);
    await page.keyboard.press("Control+a");
    const copied = await run<string>(`(() => {
      const data = new DataTransfer();
      document.getElementById("editor").dispatchEvent(
        new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }),
      );
      return data.getData("text/plain");
    })()`);
    expect(copied).toBe("@Button one\ntwothree");
  });

  it("a typed U+FFFC never makes a chip", async () => {
    await page.keyboard.insertText(`x${M}y`);
    expect(await last()).toMatchObject({ text: "xy", picks: [] });
    expect(await page.locator("#editor [data-chat-chip]").count()).toBe(0);
  });
});
