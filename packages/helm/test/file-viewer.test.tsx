// @vitest-environment jsdom
// Files' viewer over the store and a fake port: the file in a filling, numbered CodeBlock titled by
// its path, Load more while lines follow, an empty file and refusals said in text
// (docs/specs/projection.md#structure-tab, R7, R18).

import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, beforeAll, expect, test } from "vitest";

import { FileStore } from "../src/panel/file-store";
import { FileViewer } from "../src/panel/file-viewer";
import { FakeSource, settle } from "./files-fixture";

let dispose: (() => void) | undefined;
beforeAll(() => {
  // jsdom has no layout.
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

const lines = (count: number): string =>
  Array.from({ length: count }, (_, index) => `line ${String(index + 1)}\n`).join("");

async function open(
  files: Record<string, string>,
  path: string,
  setup?: (s: FakeSource) => void,
  line?: number,
) {
  const source = new FakeSource(files);
  setup?.(source);
  const host = document.createElement("div");
  document.body.append(host);
  let store!: FileStore;
  dispose = render(() => {
    store = new FileStore(source);
    return <FileViewer files={store} placement="side" highlighter={() => undefined} />;
  }, host);
  if (line === undefined) store.select(path);
  else store.reveal(path, line);
  await settle();
  const gutter = (): string[] =>
    [...host.querySelectorAll("code > span > span[aria-hidden='true']")].map(
      (cell) => cell.textContent ?? "",
    );
  const more = (): HTMLButtonElement | null =>
    host.querySelector<HTMLButtonElement>("[data-files-more] button");
  return { host, source, gutter, more };
}

test("a file shows titled by its path, numbered from line 1, filling its pane", async () => {
  const { host, gutter, more } = await open(
    { "src/a.ts": "const a = 1;\nexport { a };\n" },
    "src/a.ts",
  );
  const block = host.querySelector("[data-slot='code-block']")!;
  expect(block.textContent).toContain("src/a.ts");
  expect(block.hasAttribute("data-fill")).toBe(true);
  expect(gutter()).toEqual(["1", "2"]);
  expect(more()).toBeNull();
});

test("a file revealed at a line marks that line (R8); line 0 marks none", async () => {
  const marked = (host: HTMLElement): string[] =>
    [...host.querySelectorAll("[data-line-marked]")].map((row) => row.textContent?.trim());
  const at = await open({ "src/a.ts": lines(1_500) }, "src/a.ts", undefined, 1_200);
  expect(at.gutter()).toHaveLength(1_500);
  expect(marked(at.host)).toEqual(["1200line 1200"]);
  dispose?.();
  document.body.replaceChildren();
  const top = await open({ "src/a.ts": lines(3) }, "src/a.ts", undefined, 0);
  expect(top.gutter()).toEqual(["1", "2", "3"]);
  expect(marked(top.host)).toEqual([]);
});

test("Load more shows while lines follow and appends the next range", async () => {
  const { host, source, gutter, more } = await open({ "src/long.ts": lines(1_500) }, "src/long.ts");
  expect(gutter()).toHaveLength(1_000);
  expect(host.querySelector("[data-files-more]")!.textContent).toContain("Lines 1–1,000 shown");
  more()!.click();
  flush();
  expect(more()!.disabled).toBe(true);
  await settle();
  expect(gutter()).toHaveLength(1_500);
  expect(gutter().at(-1)).toBe("1500");
  expect(more()).toBeNull();
  expect(source.asked.read.map((read) => read.startLine)).toEqual([1, 1_001]);
});

test("a range over the size limit retries smaller; Load more continues where it stopped", async () => {
  const { gutter, more, source } = await open({ "src/wide.ts": lines(300) }, "src/wide.ts", (s) => {
    s.maxReadChars = 2_000;
  });
  // 1,000, 500 and 250 lines are refused; 125 lines of "line N\n" fit.
  expect(source.asked.read.map((read) => read.lineCount)).toEqual([1_000, 500, 250, 125]);
  expect(gutter()).toHaveLength(125);
  // The rest, lines 126 to 300, fits in one range from where the last read stopped.
  more()!.click();
  await settle();
  expect(source.asked.read.at(-1)).toMatchObject({
    startLine: 126,
    lineCount: 1_000,
  });
  expect(gutter()).toHaveLength(300);
});

test("the floor's refusal is said in text", async () => {
  const { host } = await open({ "src/huge.ts": `${"x".repeat(5_000)}\n` }, "src/huge.ts", (s) => {
    s.maxReadChars = 100;
  });
  const alert = host.querySelector("[role='alert']")!;
  expect(alert.textContent).toContain("src/huge.ts");
  expect(alert.textContent).toContain("This file has lines too long to show here.");
  // Reading again would not help.
  expect(alert.querySelector("button")).toBeNull();
});

test("a read that got no answer offers Retry, which reads the file again", async () => {
  const { host, source, gutter } = await open({ "src/a.ts": "a\n" }, "src/a.ts", (s) => {
    const read = s.read.bind(s);
    let failures = 1;
    s.read = (request) =>
      failures-- > 0 ? Promise.reject(new Error("Karst did not answer: x")) : read(request);
  });
  const alert = host.querySelector("[role='alert']")!;
  expect(alert.textContent).toContain("The file could not be read.");
  expect(alert.textContent).not.toContain("did not answer");
  [...alert.querySelectorAll("button")]
    .find((button) => button.textContent?.includes("Retry"))!
    .click();
  await settle();
  expect(gutter()).toEqual(["1"]);
  expect(source.asked.read).toHaveLength(1);
});

test("a file with no lines says so", async () => {
  const { host } = await open({ "src/empty.ts": "" }, "src/empty.ts");
  expect(host.querySelector("[data-slot='code-block']")).toBeNull();
  expect(host.textContent).toContain("This file has no lines.");
});
