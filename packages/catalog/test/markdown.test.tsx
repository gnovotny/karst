// @vitest-environment jsdom
// The catalog Markdown: default image policy, prose classes, the Link rule, and the catalog highlighter.
// Helm's no-fetch policy (#972), streaming and sanitizer cases live in packages/chat/test/markdown.test.tsx.
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { describe, expect, test, vi } from "vitest";

import { highlightCode } from "../src/solid/lib/shiki-highlighter";
import { Markdown } from "../src/solid/ui/markdown";

function mount(
  text: string,
  props: Partial<Parameters<typeof Markdown>[0]> = {},
): { host: HTMLDivElement; dispose: () => void } {
  // In the page: a table's copy actions follow its computed style there.
  const host = document.body.appendChild(document.createElement("div"));
  const stop = render(() => <Markdown text={text} {...props} />, host);
  flush();
  return {
    host,
    dispose: () => {
      stop();
      host.remove();
    },
  };
}

const ready = (host: ParentNode) => host.querySelector("[data-markdown-state='ready']");

describe("image policy", () => {
  test("the default loads Markdown and raw HTML images", async () => {
    const { host, dispose } = mount(
      '![chart](https://cdn.example.test/chart.png "Chart")\n\n<img src="https://cdn.example.test/raw.png" alt="raw">',
    );
    await vi.waitFor(() =>
      expect(host.querySelectorAll("[data-markdown-state='ready'] img")).toHaveLength(2),
    );
    const [chart, raw] = [...host.querySelectorAll("img")];
    expect(chart!.getAttribute("src")).toBe("https://cdn.example.test/chart.png");
    expect(chart!.getAttribute("alt")).toBe("chart");
    expect(raw!.getAttribute("src")).toBe("https://cdn.example.test/raw.png");
    dispose();
  });

  test("the default still removes scripts, handlers and style elements", async () => {
    const { host, dispose } = mount(
      '<style>body{display:none}</style><img src="x.png" onerror="window.__catalogExecuted=1"><script>window.__catalogExecuted=1</script>\n\nafter',
    );
    await vi.waitFor(() => expect(ready(host)?.textContent).toContain("after"));
    expect(host.querySelector("style, script, [onerror]")).toBeNull();
    expect((window as Window & { __catalogExecuted?: number }).__catalogExecuted).toBeUndefined();
    dispose();
  });

  test("link renders images as links", async () => {
    const { host, dispose } = mount("![chart](https://cdn.example.test/chart.png)", {
      images: "link",
    });
    await vi.waitFor(() =>
      expect(host.querySelector("a[href='https://cdn.example.test/chart.png']")).not.toBeNull(),
    );
    expect(host.querySelector("img")).toBeNull();
    dispose();
  });
});

describe("sanitizer", () => {
  test.each(["load", "link"] as const)(
    "form controls and author targets are removed under %s",
    async (images) => {
      const { host, dispose } = mount(
        '<form action="https://evil.example/"><input name="q"><textarea></textarea><select><option>a</option></select><button>go</button></form><a href="/x" target="_top">x</a>\n\nafter',
        { images },
      );
      await vi.waitFor(() => expect(ready(host)?.textContent).toContain("after"));
      expect(host.querySelector("form, input, textarea, select, button")).toBeNull();
      expect(host.querySelector("a[href='/x']")!.getAttribute("target")).toBe(
        images === "link" ? "_blank" : null,
      );
      dispose();
    },
  );
});

describe("prose", () => {
  test("a table sits in one named frame that scrolls sideways, each column at least 7rem", async () => {
    const { host, dispose } = mount(
      "| Model | Context | Price |\n| :-- | :-- | --: |\n| a | 1 | 2 |",
    );
    await vi.waitFor(() => expect(ready(host)?.querySelector("table") ?? null).not.toBeNull());
    const table = ready(host)!.querySelector("table")!;
    // Sanitizing runs again on the decorated HTML; the frame is added once.
    expect(host.querySelectorAll("[data-markdown-table]")).toHaveLength(1);
    const scroll = table.parentElement!;
    expect(scroll.hasAttribute("data-markdown-table-scroll")).toBe(true);
    expect(scroll.parentElement!.hasAttribute("data-markdown-table")).toBe(true);
    expect(scroll.getAttribute("role")).toBe("group");
    expect(scroll.getAttribute("aria-label")).toBe("Data table");
    expect(scroll.tabIndex).toBe(0);
    expect(scroll.classList.contains("overflow-x-auto")).toBe(true);
    expect(table.style.minWidth).toBe("21rem");
    expect(table.querySelector("th[align='right']")!.classList).toContain(
      "[&[align=right]]:text-right",
    );
    dispose();
  });

  test("http(s) links open in a new tab; paths navigate in place", async () => {
    const { host, dispose } = mount(
      "[docs](https://example.com) [orders](/orders) [mail](mailto:a@example.com) [same](http://localhost:3000/a)",
    );
    await vi.waitFor(() => expect(ready(host)?.querySelectorAll("a")).toHaveLength(4));
    const external = host.querySelector("a[href='https://example.com']")!;
    expect(external.getAttribute("target")).toBe("_blank");
    expect(external.getAttribute("rel")?.split(" ")).toEqual(
      expect.arrayContaining(["noopener", "noreferrer"]),
    );
    for (const href of ["/orders", "mailto:a@example.com", "http://localhost:3000/a"]) {
      expect(host.querySelector(`a[href='${href}']`)!.hasAttribute("target")).toBe(false);
    }
    dispose();
  });
});

describe("table copy actions", () => {
  const TABLE =
    '| Name | Note | Price |\n| :-- | :-: | --: |\n| **Box** | a \\| b, `x\\|y` | [$5](https://example.com/p) |\n| Lid | say "hi" | 2 |';
  /** Whether `element` shows, by computed style: laid out up to the document, and visible. */
  const shows = (element: Element): boolean => {
    for (let at: Element | null = element; at !== null; at = at.parentElement)
      if (at.hasAttribute("hidden") || getComputedStyle(at).display === "none") return false;
    return !["hidden", "collapse"].includes(getComputedStyle(element).visibility);
  };
  /** The copy actions shown: a hidden table's frame, with its actions, does not show. */
  const copies = (host: ParentNode) =>
    [...host.querySelectorAll<HTMLButtonElement>("button")]
      .filter(shows)
      .map((button) => [button.dataset.markdownCopy, button.textContent]);
  /** The frames shown. */
  const frames = (host: ParentNode) =>
    [...host.querySelectorAll("[data-markdown-table]")].filter(shows);

  function clipboard(write: (text: string) => Promise<void>) {
    const writeText = vi.fn(write);
    const before = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    return {
      writeText,
      restore: () =>
        before === undefined
          ? delete (navigator as { clipboard?: unknown }).clipboard
          : Object.defineProperty(navigator, "clipboard", before),
    };
  }

  test("each table gets one Copy as Markdown and one Copy as CSV, built outside the sanitizer", async () => {
    const [text, setText] = createSignal(
      `${TABLE}\n\n<button>raw</button><div data-markdown-table-actions=""><button>forged</button></div>`,
    );
    const host = document.createElement("div");
    const dispose = render(() => <Markdown text={text()} />, host);
    flush();
    await vi.waitFor(() => expect(ready(host)?.querySelector("table") ?? null).not.toBeNull());
    // The Markdown's own buttons are removed; only the table's two actions remain.
    expect(copies(host)).toEqual([
      ["markdown", "Copy as Markdown"],
      ["csv", "Copy as CSV"],
    ]);
    // A changed table morphs in place and keeps its actions: none is lost or added twice.
    setText(`${TABLE}\n| Cap | new | 3 |`);
    flush();
    await vi.waitFor(() => expect(host.querySelectorAll("tbody tr")).toHaveLength(3));
    await vi.waitFor(() => expect(ready(host)).not.toBeNull());
    expect(copies(host)).toHaveLength(2);
    expect(host.querySelectorAll("[data-markdown-table-actions]")).toHaveLength(1);
    dispose();
  });

  test("Copy as Markdown writes GFM with the cells' inline syntax; Copy as CSV the shown text", async () => {
    const { writeText, restore } = clipboard(async () => {});
    const { host, dispose } = mount(TABLE);
    try {
      await vi.waitFor(() => expect(copies(host)).toHaveLength(2));
      host.querySelector<HTMLButtonElement>("[data-markdown-copy='markdown']")!.click();
      await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(writeText.mock.calls[0]![0]).toBe(
        [
          "| Name | Note | Price |",
          "| --- | :---: | ---: |",
          "| **Box** | a \\| b, `x\\|y` | [$5](https://example.com/p) |",
          '| Lid | say "hi" | 2 |',
        ].join("\n"),
      );
      await vi.waitFor(() =>
        expect(host.querySelector("[data-markdown-copy='markdown']")!.textContent).toBe("Copied"),
      );
      host.querySelector<HTMLButtonElement>("[data-markdown-copy='csv']")!.click();
      await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
      expect(writeText.mock.calls[1]![0]).toBe(
        ["Name,Note,Price", 'Box,"a | b, x|y",$5', 'Lid,"say ""hi""",2'].join("\n"),
      );
    } finally {
      restore();
      dispose();
    }
  });

  test("Markdown cannot plant a frame: renderer attributes are stripped and a hidden table gets no actions", async () => {
    const { writeText, restore } = clipboard(async () => {});
    const { host, dispose } = mount(
      [
        '<div data-markdown-table=""><div data-markdown-table-scroll=""><table hidden><tr><td>secret</td></tr></table></div></div>',
        "",
        '<div style="display:none"><table><tr><td>styled away</td></tr></table></div>',
        "",
        '<div><span style="visibility:hidden"><table><tr><td>invisible</td></tr></table></span></div>',
        "",
        "| Shown |",
        "| --- |",
        "| yes |",
      ].join("\n"),
    );
    try {
      await vi.waitFor(() => expect(copies(host)).toHaveLength(2));
      expect(frames(host)).toHaveLength(1);
      expect(frames(host)[0]!.querySelector("table")!.textContent).toContain("Shown");
      frames(host)[0]!.querySelector<HTMLButtonElement>("[data-markdown-copy='csv']")!.click();
      await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(writeText.mock.calls[0]![0]).toBe("Shown\nyes");
    } finally {
      restore();
      dispose();
    }
  });

  test("a table a class hides shows no frame or copy actions, and gets them once the class goes", async () => {
    // Tailwind's `hidden` and `invisible`; sanitizing keeps `class`. `!important` only because
    // jsdom lets its own `table { display: table }` win over an author class.
    const sheet = document.head.appendChild(document.createElement("style"));
    sheet.textContent = ".hidden { display: none !important; } .invisible { visibility: hidden; }";
    const hiddenTables = [
      '<table class="hidden"><tr><td>secret</td></tr></table>',
      "",
      '<table class="invisible"><tr><td>ghost</td></tr></table>',
      "",
      "| Shown |",
      "| --- |",
      "| yes |",
    ].join("\n");
    const [text, setText] = createSignal(hiddenTables);
    const host = document.body.appendChild(document.createElement("div"));
    const dispose = render(() => <Markdown text={text()} />, host);
    flush();
    try {
      await vi.waitFor(() =>
        expect(host.querySelectorAll("[data-markdown-table]")).toHaveLength(3),
      );
      expect(copies(host)).toHaveLength(2);
      expect(frames(host)).toHaveLength(1);
      expect(frames(host)[0]!.querySelector("table")!.textContent).toContain("Shown");
      // The invisible table keeps its space: its frame is laid out, its ring and actions invisible.
      const invisible = host.querySelectorAll<HTMLElement>("[data-markdown-table]")[1]!;
      expect(invisible.hidden).toBe(false);
      expect(getComputedStyle(invisible).visibility).toBe("hidden");
      // The class goes: the same frame shows, with its actions.
      const frame = host.querySelector("[data-markdown-table]")!;
      setText(hiddenTables.replace('class="hidden"', ""));
      flush();
      await vi.waitFor(() => expect(copies(host)).toHaveLength(4));
      expect(host.querySelector("[data-markdown-table]")).toBe(frame);
      expect(frames(host)[0]).toBe(frame);
    } finally {
      dispose();
      host.remove();
      sheet.remove();
    }
  });

  test("a Markdown mounted inside an invisible container shows its tables' actions once it shows", async () => {
    const sheet = document.head.appendChild(document.createElement("style"));
    sheet.textContent = ".invisible { visibility: hidden; }";
    const container = document.body.appendChild(document.createElement("div"));
    container.className = "invisible";
    const host = container.appendChild(document.createElement("div"));
    const dispose = render(
      () => <Markdown text={'<table class="data"><tr><td>styled</td></tr></table>'} />,
      host,
    );
    flush();
    try {
      await vi.waitFor(() => expect(host.querySelector("[data-markdown-table]")).not.toBeNull());
      expect(copies(host)).toEqual([]);
      // Nothing re-reads the table's style when the container shows: none was hidden for it.
      container.className = "";
      expect(frames(host)).toHaveLength(1);
      expect(copies(host)).toHaveLength(2);
    } finally {
      dispose();
      container.remove();
      sheet.remove();
    }
  });

  test("a table shown again under a hidden ancestor gets copy actions", async () => {
    const { host, dispose } = mount(
      '<div style="visibility:hidden"><div style="visibility:visible"><table><tr><td>back</td></tr></table></div></div>',
    );
    try {
      await vi.waitFor(() => expect(ready(host)?.querySelector("table") ?? null).not.toBeNull());
      expect(host.querySelectorAll("[data-markdown-table]")).toHaveLength(1);
      expect(copies(host)).toHaveLength(2);
    } finally {
      dispose();
    }
  });

  test("copies leave out rows and row groups the text hid; a hidden head is not the header", async () => {
    const { writeText, restore } = clipboard(async () => {});
    const { host, dispose } = mount(
      [
        "<table>",
        '<thead style="display:none"><tr><th>secret head</th></tr></thead>',
        "<tbody><tr><td>shown</td></tr><tr hidden><td>hidden row</td></tr>",
        '<tr style="visibility:collapse"><td>collapsed</td></tr></tbody>',
        "<tbody hidden><tr><td>hidden group</td></tr></tbody>",
        '<tbody style="visibility:hidden"><tr><td>ghost</td></tr>',
        '<tr style="visibility:visible"><td>back</td></tr></tbody>',
        "</table>",
      ].join(""),
    );
    try {
      await vi.waitFor(() => expect(copies(host)).toHaveLength(2));
      host.querySelector<HTMLButtonElement>("[data-markdown-copy='csv']")!.click();
      await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(writeText.mock.calls[0]![0]).toBe("shown\nback");
      host.querySelector<HTMLButtonElement>("[data-markdown-copy='markdown']")!.click();
      await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
      expect(writeText.mock.calls[1]![0]).toBe(["| shown |", "| --- |", "| back |"].join("\n"));
    } finally {
      restore();
      dispose();
    }
  });

  test("copies leave out rows a class hides, as the page's stylesheet styles them", async () => {
    const { writeText, restore } = clipboard(async () => {});
    // Tailwind's `hidden` and `invisible`; sanitizing keeps `class`. `!important` only because
    // jsdom lets its own `thead { display: table-header-group }` win over an author class.
    const sheet = document.head.appendChild(document.createElement("style"));
    sheet.textContent = ".hidden { display: none !important; } .invisible { visibility: hidden; }";
    const host = document.body.appendChild(document.createElement("div"));
    const dispose = render(
      () => (
        <Markdown
          text={[
            "<table>",
            '<thead class="hidden"><tr><th>secret</th></tr></thead>',
            '<tbody><tr class="invisible"><td>ghost</td></tr>',
            "<tr><td>shown</td></tr>",
            '<tr style="visibility:hidden"><td style="visibility:inherit">inherited</td></tr>',
            "</tbody></table>",
          ].join("")}
        />
      ),
      host,
    );
    flush();
    try {
      await vi.waitFor(() => expect(copies(host)).toHaveLength(2));
      host.querySelector<HTMLButtonElement>("[data-markdown-copy='csv']")!.click();
      await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(writeText.mock.calls[0]![0]).toBe("shown");
      host.querySelector<HTMLButtonElement>("[data-markdown-copy='markdown']")!.click();
      await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
      expect(writeText.mock.calls[1]![0]).toBe(["| shown |", "| --- |"].join("\n"));
    } finally {
      restore();
      dispose();
      host.remove();
      sheet.remove();
    }
  });

  test("an inherited visibility defers to the ancestor: a table under a hidden one gets no actions", async () => {
    const { host, dispose } = mount(
      [
        '<div style="visibility:hidden"><div style="visibility:inherit"><table><tr><td>inherited</td></tr></table></div></div>',
        "",
        '<div style="visibility:hidden"><div style="visibility:unset"><table><tr><td>unset</td></tr></table></div></div>',
        "",
        "| Shown |",
        "| --- |",
        "| yes |",
      ].join("\n"),
    );
    try {
      await vi.waitFor(() => expect(copies(host)).toHaveLength(2));
      expect(frames(host)).toHaveLength(1);
      expect(frames(host)[0]!.querySelector("table")!.textContent).toContain("Shown");
    } finally {
      dispose();
    }
  });

  test("copies leave hidden content out, and CSV cells that start like a formula take a quote", async () => {
    const { writeText, restore } = clipboard(async () => {});
    const { host, dispose } = mount(
      [
        "| Item | Formula |",
        "| --- | --- |",
        '| x<span hidden>secret</span><span style="display:none">gone</span><span style="visibility:hidden">ghost</span> | =SUM(A1) |',
        "| @me | -5 |",
        "| +1 | ok |",
      ].join("\n"),
    );
    try {
      await vi.waitFor(() => expect(copies(host)).toHaveLength(2));
      host.querySelector<HTMLButtonElement>("[data-markdown-copy='csv']")!.click();
      await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(writeText.mock.calls[0]![0]).toBe(
        ["Item,Formula", "x,'=SUM(A1)", "'@me,'-5", "'+1,ok"].join("\n"),
      );
      host.querySelector<HTMLButtonElement>("[data-markdown-copy='markdown']")!.click();
      await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
      expect(writeText.mock.calls[1]![0]).not.toMatch(/secret|gone|ghost/);
    } finally {
      restore();
      dispose();
    }
  });

  test("Copy as Markdown round-trips code with backticks, a ! before a link, an entity and an unbalanced parenthesis", async () => {
    const { writeText, restore } = clipboard(async () => {});
    const { host, dispose } = mount(
      [
        "| Cell |",
        "| --- |",
        "| `` a`b `` |",
        "| Hi\\![x](https://e.com/a) |",
        "| &amp;amp; |",
        "| [doc](<https://e.com/a_(b>) |",
      ].join("\n"),
    );
    try {
      await vi.waitFor(() => expect(copies(host)).toHaveLength(2));
      host.querySelector<HTMLButtonElement>("[data-markdown-copy='markdown']")!.click();
      await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      const copied = writeText.mock.calls[0]![0];
      expect(copied.split("\n").slice(2)).toEqual([
        "| ``a`b`` |",
        "| Hi\\![x](https://e.com/a) |",
        "| \\&amp; |",
        "| [doc](<https://e.com/a_(b>) |",
      ]);
      // The copy renders as the table it came from.
      const again = mount(copied);
      try {
        await vi.waitFor(() => expect(again.host.querySelector("tbody") ?? null).not.toBeNull());
        const cells = (root: ParentNode) =>
          [...root.querySelectorAll("tbody td")].map((cell) => cell.innerHTML);
        expect(cells(again.host)).toEqual(cells(host));
      } finally {
        again.dispose();
      }
    } finally {
      restore();
      dispose();
    }
  });

  test("a streaming table keeps its frame, its copy actions, their focus and their Copied label", async () => {
    const { restore } = clipboard(async () => {});
    const [text, setText] = createSignal("| A | B |\n| - | - |\n| 1 | 2 |");
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = render(() => <Markdown text={text()} final={false} />, host);
    flush();
    try {
      await vi.waitFor(() => expect(copies(host)).toHaveLength(2));
      const frame = host.querySelector("[data-markdown-table]")!;
      const scroll = host.querySelector("[data-markdown-table-scroll]")!;
      const button = host.querySelector<HTMLButtonElement>("[data-markdown-copy='markdown']")!;
      button.focus();
      button.click();
      await vi.waitFor(() => expect(button.textContent).toBe("Copied"));
      // A table the text does not style is framed without reading its style, chunk after chunk.
      const styleReads = vi.spyOn(window, "getComputedStyle");
      for (const row of ["| 3 | 4 |", "| 5 | 6 |", "| 7 |"]) {
        setText(`${text()}\n${row}`);
        flush();
        // Never a plain-text stand-in between chunks.
        expect(host.querySelector("[data-markdown-table]")).toBe(frame);
        await vi.waitFor(() =>
          expect(
            host.querySelector("[data-markdown-state]")!.getAttribute("data-markdown-raw"),
          ).toContain(row),
        );
      }
      expect(styleReads).not.toHaveBeenCalled();
      styleReads.mockRestore();
      expect(host.querySelectorAll("tbody tr")).toHaveLength(4);
      expect(host.querySelector("[data-markdown-table]")).toBe(frame);
      expect(host.querySelector("[data-markdown-table-scroll]")).toBe(scroll);
      expect(host.querySelector("[data-markdown-copy='markdown']")).toBe(button);
      expect(document.activeElement).toBe(button);
      expect(button.textContent).toBe("Copied");
      expect(copies(host)).toHaveLength(2);
    } finally {
      restore();
      dispose();
      host.remove();
    }
  });

  test("Copied goes back 1.5 s after a slow write settles, not after the click", async () => {
    let resolve!: () => void;
    const { restore } = clipboard(
      () =>
        new Promise<void>((done) => {
          resolve = done;
        }),
    );
    const { host, dispose } = mount(TABLE);
    try {
      await vi.waitFor(() => expect(copies(host)).toHaveLength(2));
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const button = host.querySelector<HTMLButtonElement>("[data-markdown-copy='csv']")!;
      button.click();
      vi.advanceTimersByTime(2_000);
      expect(button.textContent).toBe("Copy as CSV");
      resolve();
      await Promise.resolve();
      await Promise.resolve();
      expect(button.textContent).toBe("Copied");
      vi.advanceTimersByTime(1_499);
      expect(button.textContent).toBe("Copied");
      vi.advanceTimersByTime(1);
      expect(button.textContent).toBe("Copy as CSV");
    } finally {
      vi.useRealTimers();
      restore();
      dispose();
    }
  });

  test("table cells take their own direction", async () => {
    const { host, dispose } = mount("| A |\n| - |\n| שלום |");
    await vi.waitFor(() => expect(ready(host)?.querySelector("td") ?? null).not.toBeNull());
    for (const cell of host.querySelectorAll("th, td")) {
      expect(cell.getAttribute("dir")).toBe("auto");
      expect(cell.classList).toContain("[unicode-bidi:plaintext]");
    }
    dispose();
  });

  test("a refused clipboard write says so instead of Copied", async () => {
    const { restore } = clipboard(async () => {
      throw new Error("denied");
    });
    const { host, dispose } = mount(TABLE);
    try {
      await vi.waitFor(() => expect(copies(host)).toHaveLength(2));
      host.querySelector<HTMLButtonElement>("[data-markdown-copy='csv']")!.click();
      await vi.waitFor(() =>
        expect(host.querySelector("[data-markdown-copy='csv']")!.textContent).toBe("Copy failed"),
      );
    } finally {
      restore();
      dispose();
    }
  });
});

describe("highlighting", () => {
  test("finished text renders parsed at once: code waits for its colors only, not the rest", () => {
    // The highlighter never answers: what shows is what renders without it.
    const highlighter = () => new Promise<never>(() => {});
    const plain = mount("## Title\n\nSome **bold** text.\n\n| A |\n| - |\n| 1 |", {
      highlighter,
    });
    const coded = mount("## Title\n\n```ts\nconst a = 1;\n```\n\nAfter.", { highlighter });
    try {
      // Without code the block is ready in the render that mounts it, at its final height.
      expect(plain.host.querySelector("[data-markdown-state='pending']")).toBeNull();
      expect(plain.host.querySelector("[data-markdown-state='ready'] h2")?.textContent).toBe(
        "Title",
      );
      expect(plain.host.querySelector("strong")?.textContent).toBe("bold");
      expect(plain.host.querySelectorAll("[data-markdown-table] table")).toHaveLength(1);
      // With code, the parsed Markdown shows while the colors load: its code is a plain block of
      // the same box, and no Markdown source shows.
      expect(coded.host.querySelector("[data-markdown-state='pending'] h2")?.textContent).toBe(
        "Title",
      );
      expect(coded.host.querySelector("pre > code")?.textContent?.trimEnd()).toBe("const a = 1;");
      expect(coded.host.textContent).not.toContain("##");
      expect(coded.host.textContent).not.toContain("```");
    } finally {
      plain.dispose();
      coded.dispose();
    }
  });

  test("a shown code block keeps advancing while highlighting is slower than the chunks", async () => {
    // Each highlight waits until the test settles it; chunks arrive before the previous one is done.
    const pending: { readonly source: string; readonly settle: () => void }[] = [];
    const highlightCode = (source: string) =>
      new Promise<string>((resolve) => {
        pending.push({
          source,
          settle: () => resolve(`<pre class="shiki"><code>${source}</code></pre>`),
        });
      });
    const settle = (line: string) => {
      const at = pending.findIndex((entry) => entry.source.trimEnd().endsWith(line));
      pending.splice(at, 1)[0]!.settle();
    };
    const [text, setText] = createSignal("```ts\nline1");
    const host = document.createElement("div");
    const dispose = render(
      () => (
        <Markdown
          text={text()}
          final={false}
          highlighter={() => Promise.resolve({ highlightCode })}
        />
      ),
      host,
    );
    flush();
    const shown = () => host.querySelector("[data-markdown-state='ready'] pre.shiki")?.textContent;
    try {
      await vi.waitFor(() => expect(pending).toHaveLength(1));
      settle("line1");
      await vi.waitFor(() => expect(shown()).toBe("line1"));
      for (const line of ["line2", "line3", "line4"]) {
        setText(`${text()}\n${line}`);
        flush();
      }
      await vi.waitFor(() => expect(pending).toHaveLength(3));
      // A render finished after newer chunks still shows: it is newer than what is shown.
      settle("line3");
      await vi.waitFor(() => expect(shown()).toContain("line3"));
      // An older one that finishes later does not take the block back.
      settle("line2");
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(shown()).toContain("line3");
      settle("line4");
      await vi.waitFor(() => expect(shown()).toContain("line4"));
    } finally {
      dispose();
    }
  });

  test("raw HTML code with a language class is colored whatever its attributes' order", async () => {
    const highlightCode = (source: string) =>
      Promise.resolve(`<pre class="shiki"><code>${source}</code></pre>`);
    const { host, dispose } = mount(
      '<pre><code data-x="1" class="language-ts">const a = 1;</code></pre>',
      {
        highlighter: () => Promise.resolve({ highlightCode }),
      },
    );
    try {
      await vi.waitFor(() =>
        expect(host.querySelector("[data-markdown-state='ready'] pre.shiki")).not.toBeNull(),
      );
    } finally {
      dispose();
    }
  });

  test("fenced code loads the catalog highlighter by default", async () => {
    const { host, dispose } = mount("```ts\nconst value = 1;\n```");
    await vi.waitFor(
      () => expect(host.querySelector("[data-markdown-state='ready'] pre.shiki")).not.toBeNull(),
      { timeout: 10_000 },
    );
    expect(host.querySelector("pre.shiki")?.textContent?.trimEnd()).toBe("const value = 1;");
    expect(host.querySelector("pre.shiki")?.getAttribute("tabindex")).toBe("0");
    dispose();
  });

  test("Shiki emits both theme colors as variables for every supported language", async () => {
    const examples = [
      ["javascript", "const value = 1;"],
      ["typescript", "const value: number = 1;"],
      ["jsx", "const value = <b>hello</b>;"],
      ["tsx", "const value: number = <b>1</b>;"],
      ["css", ".item { color: red; }"],
      ["json", '{"value": 1}'],
      ["markdown", "# Heading"],
      ["html", "<main>hello</main>"],
      ["bash", "echo hello"],
    ] as const;
    for (const [language, source] of examples) {
      const template = document.createElement("template");
      template.innerHTML = await highlightCode(source, language);
      const pre = template.content.querySelector("pre.shiki")!;
      expect(pre.textContent).toBe(source);
      const token = pre.querySelector("span[style]")!.getAttribute("style")!;
      expect(token).toMatch(/--shiki-light:#[0-9a-f]{6}/iu);
      expect(token).toMatch(/--shiki-dark:#[0-9a-f]{6}/iu);
      // No inline `color:`: theme.css picks the variable, so code follows the dark theme.
      expect(token).not.toMatch(/(?:^|;)\s*color:/iu);
    }
  });
});
