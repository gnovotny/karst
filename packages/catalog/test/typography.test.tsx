// @vitest-environment jsdom
// Typography components and CodeBlock: elements, the Link rule, highlighting and copy.
import type { JSX } from "@solidjs/web";
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, describe, expect, test, vi } from "vitest";

import { pathLanguage } from "../src/solid/lib/code-highlighter";
import { codeRows, highlightSources } from "../src/solid/lib/code-lines";
import { CodeBlock } from "../src/solid/ui/code-block";
import { Blockquote, Heading, Link, Text } from "../src/solid/ui/typography";

const disposers: (() => void)[] = [];
afterEach(() => {
  while (disposers.length > 0) disposers.pop()!();
});

function mount(fn: () => JSX.Element): HTMLDivElement {
  const host = document.createElement("div");
  disposers.push(render(fn, host));
  flush();
  return host;
}

describe("typography", () => {
  test("Heading renders its level's element", () => {
    const host = mount(() => (
      <>
        <Heading>Two</Heading>
        <Heading level={4}>Four</Heading>
      </>
    ));
    expect(host.querySelector("h2")?.textContent).toBe("Two");
    expect(host.querySelector("h4")?.textContent).toBe("Four");
  });

  test("Text and Blockquote render paragraph and attributed quote", () => {
    const host = mount(() => (
      <>
        <Text variant="small" tone="muted">
          Note
        </Text>
        <Blockquote cite="Ada">Quote</Blockquote>
      </>
    ));
    expect(host.querySelector("p")?.textContent).toBe("Note");
    expect(host.querySelector("p")?.className).toBe("text-sm text-muted-foreground");
    expect(host.querySelector("blockquote footer")?.textContent).toBe("— Ada");
  });

  test("Text renders the element `as` names, a status tone apart from its size, and truncation", () => {
    const host = mount(() => (
      <>
        <Text as="span" variant="caption" tone="error" truncate>
          Payment failed
        </Text>
        <Text as="label" for="email">
          Email
        </Text>
        <Heading level={3} truncate>
          Orders
        </Heading>
      </>
    ));
    expect(host.querySelector("p")).toBeNull();
    expect(host.querySelector("span")?.className).toBe(
      "text-xs text-error-foreground min-w-0 truncate",
    );
    expect(host.querySelector("label")?.getAttribute("for")).toBe("email");
    expect(host.querySelector("h3")?.className).toMatch(/ min-w-0 truncate$/u);
  });

  test("Link opens http(s) URLs in a new tab and leaves paths to the router", () => {
    const host = mount(() => (
      <>
        <Link href="https://example.com">out</Link>
        <Link href="/orders">in</Link>
      </>
    ));
    const [external, internal] = [...host.querySelectorAll("a")];
    expect(external!.getAttribute("target")).toBe("_blank");
    expect(external!.getAttribute("rel")).toBe("noopener noreferrer");
    expect(internal!.hasAttribute("target")).toBe(false);
    expect(internal!.hasAttribute("rel")).toBe(false);
  });

  test("Link opens a host the page resolves elsewhere in a new tab", () => {
    const host = mount(() => (
      <>
        <Link href="//evil.example/a">a</Link>
        <Link href={"/\\evil.example"}>b</Link>
      </>
    ));
    for (const anchor of host.querySelectorAll("a"))
      expect(anchor.getAttribute("target")).toBe("_blank");
  });

  test("Link renders no href for a scheme other than http, https, mailto and tel", () => {
    const host = mount(() => (
      <>
        <Link href="javascript:alert(1)">js</Link>
        <Link href=" JavaScript:alert(1)">spaced</Link>
        <Link href="data:text/html,x">data</Link>
        <Link href="mailto:a@example.com">mail</Link>
        <Link href="tel:+100">tel</Link>
        <Link href="#top">frag</Link>
        <Link href="orders/1">rel</Link>
      </>
    ));
    expect([...host.querySelectorAll("a")].map((anchor) => anchor.getAttribute("href"))).toEqual([
      null,
      null,
      null,
      "mailto:a@example.com",
      "tel:+100",
      "#top",
      "orders/1",
    ]);
  });
});

describe("CodeBlock", () => {
  const fakeHighlighter = vi.fn(async () => ({
    highlightCode: async (source: string) =>
      `<pre class="shiki" style="--shiki-light:#111111;--shiki-dark:#eeeeee"><code><span class="line"><span style="--shiki-light:#d73a49;--shiki-dark:#f97583">${source}</span></span></code></pre>`,
  }));

  test("highlights a supported language through the given highlighter", async () => {
    const host = mount(() => (
      <CodeBlock code="const a" language="ts" highlighter={fakeHighlighter} />
    ));
    await vi.waitFor(() => expect(host.querySelector("pre.shiki span[style]")).not.toBeNull());
    expect(host.querySelector("pre.shiki")?.getAttribute("style")).toMatch(
      /--shiki-dark:\s*#eeeeee/u,
    );
    expect(host.querySelector("pre.shiki")?.textContent).toBe("const a");
    expect(
      host
        .querySelector("[data-slot='code-block'] [tabindex='0']")
        ?.contains(host.querySelector("pre.shiki")),
    ).toBe(true);
  });

  test("an unsupported language stays plain without loading a highlighter", async () => {
    const loader = vi.fn(fakeHighlighter);
    const host = mount(() => <CodeBlock code="<b>x</b>" language="cobol" highlighter={loader} />);
    await Promise.resolve();
    expect(loader).not.toHaveBeenCalled();
    expect(host.querySelector("pre code")?.textContent).toBe("<b>x</b>");
    expect(host.querySelector("b")).toBeNull();
  });

  test("title, line numbers and copy", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const host = mount(() => <CodeBlock code={"a\nb\nc\n"} title="main.ts" lineNumbers />);
    expect(host.textContent).toContain("main.ts");
    expect(gutter(host)).toEqual(["1", "2", "3"]);
    expect(host.querySelector("pre")?.textContent).toBe("1a\n2b\n3c");
    const button = host.querySelector<HTMLButtonElement>("button[aria-label='Copy code']")!;
    button.click();
    await vi.waitFor(() =>
      expect(host.querySelector("button[aria-label='Copied']")).not.toBeNull(),
    );
    expect(writeText).toHaveBeenCalledWith("a\nb\nc\n");
  });

  test("an empty title or label shows no header", () => {
    const host = mount(() => <CodeBlock code="x" title="" label="" />);
    expect(host.querySelector("[data-slot='code-block'] > .absolute button")).not.toBeNull();
    expect(host.querySelector(".border-b")).toBeNull();
  });

  test("label sits before the title in the header", () => {
    const host = mount(() => <CodeBlock code="x" label="Before" title="src/app.tsx" />);
    const spans = [
      ...host.querySelectorAll(
        "[data-slot='code-block'] > div:first-child > div:first-child > span",
      ),
    ];
    expect(spans.map((span) => span.textContent)).toEqual(["Before", "src/app.tsx"]);
    expect(spans[1]?.getAttribute("title")).toBe("src/app.tsx");
  });

  test("Shiki's lines become rows, and a trailing newline adds none", async () => {
    const source = "const a = `x\ny`;\nconst b = 1;\n";
    const host = mount(() => <CodeBlock code={source} language="ts" />);
    await vi.waitFor(() => expect(host.querySelector("pre.shiki")).not.toBeNull(), {
      timeout: 10_000,
    });
    expect(rowTexts(host)).toEqual(["const a = `x", "y`;", "const b = 1;"]);
    expect(
      host.querySelectorAll("pre.shiki code > span > span span[style]").length,
    ).toBeGreaterThan(0);
    expect(host.querySelector("pre.shiki")?.textContent).toBe("const a = `x\ny`;\nconst b = 1;");
  });

  test("a patch's prefixes become marks, highlighted per side; other lines stay plain", async () => {
    const sources: string[] = [];
    const recording = vi.fn(async () => ({
      highlightCode: async (source: string) => {
        sources.push(source);
        return shikiLike(source);
      },
    }));
    const patch = "*** Update File: a.ts\n@@ f()\n const a = 1;\n-const b = `x;\n+const b = 2;\n";
    const host = mount(() => (
      <CodeBlock code={patch} diff path="src/a.ts" lineNumbers highlighter={recording} />
    ));
    expect(rowTexts(host)).toEqual([
      "*** Update File: a.ts",
      "@@ f()",
      "const a = 1;",
      "const b = `x;",
      "const b = 2;",
    ]);
    expect(gutter(host)).toEqual(["", "", "", "−", "+"]);
    expect(
      [...host.querySelectorAll("code > span")].map((row) => row.getAttribute("data-mark")),
    ).toEqual([null, null, null, "remove", "add"]);
    await vi.waitFor(() => expect(host.querySelector("pre.shiki")).not.toBeNull());
    expect(sources).toEqual(["const a = 1;\nconst b = 2;", "const a = 1;\nconst b = `x;"]);
    const rows = [...host.querySelectorAll("code > span")];
    expect(rows[0]?.querySelector("[data-token]")).toBeNull();
    expect(rows[3]?.querySelector("[data-token]")?.textContent).toBe("const b = `x;");
    expect(rows[4]?.querySelector("[data-token]")?.textContent).toBe("const b = 2;");
  });

  test("mark tints every line, and copy keeps the code without prefixes", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const code = "const a = 1;\n-b\n";
    const host = mount(() => <CodeBlock code={code} mark="remove" lineNumbers />);
    expect(rowTexts(host)).toEqual(["const a = 1;", "-b"]);
    expect(gutter(host)).toEqual(["−", "−"]);
    expect(
      [...host.querySelectorAll("code > span")].map((row) => row.getAttribute("data-mark")),
    ).toEqual(["remove", "remove"]);
    host.querySelector<HTMLButtonElement>("button[aria-label='Copy code']")!.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(code));
    expect(gutter(mount(() => <CodeBlock code="x" mark="add" />))).toEqual(["+"]);
  });

  test("compact caps the shown text with a note, and copy keeps the whole", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const code = `${"x".repeat(1000)}\n${"y".repeat(1000)}`;
    const host = mount(() => <CodeBlock code={code} compact />);
    expect(rowTexts(host)).toEqual(["x".repeat(1000), "y".repeat(599)]);
    expect(host.textContent).toContain("Showing the first 1,600 characters");
    host.querySelector<HTMLButtonElement>("button[aria-label='Copy code']")!.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(code));
  });

  test("maxChars sets the cap; without one a default block shows everything", () => {
    const capped = mount(() => <CodeBlock code="abcdef" maxChars={3} />);
    expect(rowTexts(capped)).toEqual(["abc"]);
    expect(capped.textContent).toContain("Showing the first 3 characters");
    const whole = mount(() => <CodeBlock code={"z".repeat(2000)} />);
    expect(rowTexts(whole)).toEqual(["z".repeat(2000)]);
    expect(whole.textContent).not.toContain("Showing the first");
  });

  // A narrow side panel: a preview of the first lines grows in place on request, with no scroller
  // of its own, so the page around it is the only one that scrolls.
  test("previewLines shows the first lines, then grows in place; no height cap", () => {
    const code = ["a", "b", "c", "d", "e"].join("\n");
    const host = mount(() => <CodeBlock code={code} previewLines={3} />);
    const scroller = host.querySelector("[data-slot='code-block'] [tabindex='0']")!;
    expect(scroller.className).not.toContain("max-h-");
    expect(rowTexts(host)).toEqual(["a", "b", "c"]);
    const more = host.querySelector<HTMLButtonElement>("button[data-code-preview]")!;
    expect(more.textContent).toBe("Show all 5 lines");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    more.click();
    flush();
    expect(rowTexts(host)).toEqual(["a", "b", "c", "d", "e"]);
    expect(more.textContent).toBe("Show fewer lines");
    expect(more.getAttribute("aria-expanded")).toBe("true");
    more.click();
    flush();
    expect(rowTexts(host)).toEqual(["a", "b", "c"]);
  });

  // A file viewer opened at a line: the line is tinted and scrolled to once, not again as more
  // lines are appended below it.
  // A file viewer opened at a line: the line is tinted and centred in the block's own scroller once
  // it shows, again when the line changes, not as lines are appended, and nothing around scrolls.
  test("markLine tints its line and centres it in the block's own scroller", () => {
    // jsdom has no layout: rows 20 px tall from the top of a 100 px scroller.
    const isScroller = (element: Element) =>
      element.getAttribute("tabindex") === "0" &&
      element.parentElement?.dataset.slot === "code-block";
    const scrollerOf = (element: Element) =>
      element.closest("[data-slot='code-block']")!.querySelector("[tabindex='0']")!;
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      if (isScroller(this)) return { top: 0, height: 100 } as DOMRect;
      const index = [...(this.parentElement?.children ?? [])].indexOf(this);
      return { top: index * 20 - scrollerOf(this).scrollTop, height: 20 } as DOMRect;
    });
    const clientHeight = Object.getOwnPropertyDescriptor(Element.prototype, "clientHeight")!;
    Object.defineProperty(Element.prototype, "clientHeight", {
      configurable: true,
      get(this: Element) {
        return isScroller(this) ? 100 : 0;
      },
    });
    const intoView = vi.fn();
    Element.prototype.scrollIntoView = intoView;
    try {
      const lines = (count: number) =>
        Array.from({ length: count }, (_, index) => `l${String(index + 1)}`).join("\n");
      const [code, setCode] = createSignal("l1");
      const [line, setLine] = createSignal(10);
      const host = mount(() => (
        <div data-around="">
          <CodeBlock code={code()} markLine={line()} lineNumbers />
        </div>
      ));
      const scroller = host.querySelector("[data-slot='code-block'] [tabindex='0']")!;
      expect(host.querySelector("[data-line-marked]")).toBeNull();
      expect(scroller.scrollTop).toBe(0);

      setCode(lines(20));
      flush();
      const marked = host.querySelectorAll("[data-line-marked]");
      expect(marked).toHaveLength(1);
      expect(marked[0]!.textContent).toContain("l10");
      expect(marked[0]!.className).toContain("bg-warning");
      // Row 10's top (180) less half of what the scroller shows around it ((100 - 20) / 2).
      expect(scroller.scrollTop).toBe(140);

      setLine(5);
      flush();
      expect(host.querySelector("[data-line-marked]")!.textContent).toContain("l5");
      expect(scroller.scrollTop).toBe(40);

      setCode(lines(25));
      flush();
      expect(scroller.scrollTop).toBe(40);
      expect(gutter(host)).toHaveLength(25);
      expect(intoView).not.toHaveBeenCalled();
      expect(host.querySelector<HTMLElement>("[data-around]")!.scrollTop).toBe(0);
      expect(host.scrollTop).toBe(0);
    } finally {
      rect.mockRestore();
      Object.defineProperty(Element.prototype, "clientHeight", clientHeight);
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  test("markLine absent or out of range marks nothing", () => {
    for (const line of [undefined, 0, 4, 1.5]) {
      const host = mount(() => <CodeBlock code={"a\nb\nc"} markLine={line} />);
      expect(host.querySelector("[data-line-marked]")).toBeNull();
    }
  });

  // A pane-sized viewer: the block takes its container's height and scrolls there, not at 432 px.
  test("fill fills its container's height and scrolls inside it instead of the 432 px cap", () => {
    const capped = mount(() => <CodeBlock code="a" />);
    const filled = mount(() => <CodeBlock code="a" title="a.ts" fill />);
    const scroller = (host: HTMLElement) =>
      host.querySelector("[data-slot='code-block'] [tabindex='0']")!.className.split(" ");
    expect(scroller(capped)).toContain("max-h-[432px]");
    expect(scroller(filled)).not.toContain("max-h-[432px]");
    expect(scroller(filled)).toEqual(
      expect.arrayContaining(["min-h-0", "flex-1", "overflow-auto"]),
    );
    // The root's classes stay one static string (`component-classes.gen.ts`); `data-fill` sets them.
    const root = filled.querySelector("[data-slot='code-block']")!;
    expect(root.hasAttribute("data-fill")).toBe(true);
    expect(root.className.split(" ")).toEqual(
      expect.arrayContaining(["data-[fill]:flex", "data-[fill]:h-full", "data-[fill]:flex-col"]),
    );
    expect(capped.querySelector("[data-slot='code-block']")!.hasAttribute("data-fill")).toBe(false);
  });

  test("previewLines: a short block has no button, and compact's character cap does not apply", () => {
    const short = mount(() => <CodeBlock code={"a\nb"} previewLines={3} />);
    expect(short.querySelector("button[data-code-preview]")).toBeNull();
    const long = `${"x".repeat(1000)}\n${"y".repeat(1000)}`;
    const host = mount(() => <CodeBlock code={long} compact previewLines={3} />);
    expect(rowTexts(host)).toEqual(["x".repeat(1000), "y".repeat(1000)]);
    expect(host.textContent).not.toContain("Showing the first");
  });

  test("previewLines highlights only the lines it shows until it grows", async () => {
    const sources: string[] = [];
    const recording = vi.fn(async () => ({
      highlightCode: async (source: string) => {
        sources.push(source);
        return shikiLike(source);
      },
    }));
    const host = mount(() => (
      <CodeBlock code={"a\nb\nc\nd"} language="ts" previewLines={2} highlighter={recording} />
    ));
    await vi.waitFor(() => expect(sources).toEqual(["a\nb"]));
    host.querySelector<HTMLButtonElement>("button[data-code-preview]")!.click();
    flush();
    await vi.waitFor(() => expect(sources).toEqual(["a\nb", "a\nb\nc\nd"]));
  });

  test("wrap soft-wraps long lines under a hanging indent instead of scrolling sideways", () => {
    const host = mount(() => <CodeBlock code={"top\n    deep\n\tx"} wrap />);
    expect(host.querySelector("pre")!.className).not.toContain("w-max");
    const cells = [...host.querySelectorAll<HTMLElement>("code > span > span:last-child")];
    for (const cell of cells) expect(cell.className).toContain("whitespace-pre-wrap");
    // A continuation lines up two columns past the line's own indent.
    expect(cells.map((cell) => [cell.style.paddingLeft, cell.style.textIndent])).toEqual([
      ["calc(2ch + 0.75rem)", "-2ch"],
      ["calc(6ch + 0.75rem)", "-6ch"],
      ["calc(4ch + 0.75rem)", "-4ch"],
    ]);
    const plain = mount(() => <CodeBlock code="top" />);
    expect(plain.querySelector("pre")!.className).toContain("w-max");
  });

  test("path picks the language from its extension; language wins", async () => {
    const languages: string[] = [];
    const recording = vi.fn(async () => ({
      highlightCode: async (source: string, language: string) => {
        languages.push(language);
        return shikiLike(source);
      },
    }));
    mount(() => <CodeBlock code="a" path="lib/x.mjs" highlighter={recording} />);
    mount(() => <CodeBlock code="a" path="README.md" language="json" highlighter={recording} />);
    mount(() => <CodeBlock code="a" path="src/page.astro" highlighter={recording} />);
    await vi.waitFor(() => expect(languages).toHaveLength(2));
    expect(languages.sort()).toEqual(["javascript", "json"]);
  });

  // A parent that rebuilds its data per update hands CodeBlock equal text through a new object.
  function sourcedBlock(initial: string) {
    const sources: string[] = [];
    const recording = vi.fn(async () => ({
      highlightCode: async (source: string) => {
        sources.push(source);
        return shikiLike(source);
      },
    }));
    const [detail, setDetail] = createSignal({ text: initial, json: true });
    const host = mount(() => (
      <CodeBlock
        code={detail().text}
        language={detail().json ? "json" : "text"}
        maxChars={20_000}
        highlighter={recording}
      />
    ));
    return { host, sources, setText: (text: string) => setDetail({ text, json: true }) };
  }

  test("equal text through a new object keeps the highlighted lines without highlighting again", async () => {
    const { host, sources, setText } = sourcedBlock('{\n  "a": 1\n}');
    await vi.waitFor(() => expect(host.querySelector("pre.shiki [data-token]")).not.toBeNull());
    const pre = host.querySelector("pre.shiki");
    const token = host.querySelector("pre.shiki [data-token]");
    setText('{\n  "a": 1\n}');
    flush();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sources).toHaveLength(1);
    expect(host.querySelector("pre.shiki")).toBe(pre);
    expect(host.querySelector("pre.shiki [data-token]")).toBe(token);
  });

  test("changed text highlights again", async () => {
    const { host, sources, setText } = sourcedBlock('{\n  "a": 1\n}');
    await vi.waitFor(() => expect(sources).toHaveLength(1));
    setText('{\n  "a": 2\n}');
    flush();
    await vi.waitFor(() => expect(sources).toHaveLength(2));
    await vi.waitFor(() =>
      expect(host.querySelector("pre.shiki")?.textContent).toBe('{\n  "a": 2\n}'),
    );
  });

  test("changed text keeps the unchanged lines highlighted and shows changed lines plain until their highlight lands", async () => {
    const pending: { source: string; resolve: () => void }[] = [];
    const deferred = vi.fn(async () => ({
      highlightCode: (source: string) =>
        new Promise<string>((resolve) => {
          pending.push({ source, resolve: () => resolve(shikiLike(source)) });
        }),
    }));
    const [state, setState] = createSignal({ text: "a\nb", language: "json" });
    const host = mount(() => (
      <CodeBlock code={state().text} language={state().language} highlighter={deferred} />
    ));
    /** Each row as its text and, when highlighted, its token's text. */
    const shown = () =>
      [...host.querySelectorAll("code > span")].map((row) => {
        const token = row.querySelector("[data-token]")?.textContent;
        const text = (row.lastElementChild?.textContent ?? "").replace(/\n$/u, "");
        return token === undefined ? text : `<${token}>`;
      });
    const settle = async () => {
      flush();
      await new Promise((resolve) => setTimeout(resolve, 0));
    };

    await vi.waitFor(() => expect(pending).toHaveLength(1));
    pending[0]!.resolve();
    await vi.waitFor(() => expect(shown()).toEqual(["<a>", "<b>"]));

    setState({ text: "a\nb\nc", language: "json" });
    await settle();
    expect(pending.map((call) => call.source)).toEqual(["a\nb", "a\nb\nc"]);
    expect(shown()).toEqual(["<a>", "<b>", "c"]);

    setState({ text: "a\nB\nc", language: "json" });
    await settle();
    expect(pending).toHaveLength(3);
    expect(shown()).toEqual(["<a>", "B", "c"]);

    pending[1]!.resolve();
    await settle();
    expect(shown()).toEqual(["<a>", "B", "c"]);

    pending[2]!.resolve();
    await vi.waitFor(() => expect(shown()).toEqual(["<a>", "<B>", "<c>"]));

    setState({ text: "a\nB\nc", language: "text" });
    flush();
    expect(shown()).toEqual(["a", "B", "c"]);
    expect(host.querySelector("pre.shiki")).toBeNull();
  });
});

describe("code rows", () => {
  test("codeRows splits, strips patch prefixes and cuts", () => {
    expect(codeRows("a\nb\n", false, undefined)).toEqual({
      rows: [{ text: "a" }, { text: "b" }],
      cut: undefined,
    });
    expect(codeRows("+a\n-b\n c\n\n@@\n", true, undefined).rows).toEqual([
      { text: "a", mark: "add" },
      { text: "b", mark: "remove" },
      { text: "c" },
      { text: "" },
      { text: "@@", meta: true },
    ]);
    expect(codeRows("a\n+b", false, undefined, "add").rows).toEqual([
      { text: "a", mark: "add" },
      { text: "+b", mark: "add" },
    ]);
    expect(codeRows("+a", true, undefined, "remove").rows).toEqual([{ text: "a", mark: "add" }]);
    expect(codeRows("abcd", false, 4).cut).toBeUndefined();
    expect(codeRows("abcde", false, 4)).toEqual({ rows: [{ text: "abcd" }], cut: 4 });
    expect(codeRows("abcde", false, 2.7).cut).toBe(2);
    expect(codeRows("abcde", false, -3)).toEqual({ rows: [{ text: "" }], cut: 0 });
    expect(codeRows("abcde", false, Number.POSITIVE_INFINITY).cut).toBeUndefined();
    expect(codeRows("abcde", false, Number.NaN).cut).toBeUndefined();
  });

  test("highlightSources: one source for code, new and old sides for a patch", () => {
    expect(highlightSources(codeRows("a\nb", false, undefined).rows)).toEqual([[0, 1]]);
    expect(highlightSources(codeRows("@@\n a\n+b", true, undefined).rows)).toEqual([[1, 2]]);
    expect(highlightSources(codeRows("@@\n a\n-b\n+c", true, undefined).rows)).toEqual([
      [1, 3],
      [1, 2],
    ]);
    expect(highlightSources(codeRows("@@", true, undefined).rows)).toEqual([]);
  });

  test("pathLanguage maps EmDash Build's extensions, minus Astro", () => {
    expect(pathLanguage("src/a.tsx")).toBe("tsx");
    expect(pathLanguage("b.CJS")).toBe("javascript");
    expect(pathLanguage("c.md")).toBe("markdown");
    expect(pathLanguage("d.astro")).toBeUndefined();
    expect(pathLanguage("e.constructor")).toBeUndefined();
    expect(pathLanguage(undefined)).toBeUndefined();
  });
});

/** Shiki's output shape: one `span.line` per source line, joined by newlines. */
function shikiLike(source: string): string {
  const lines = source
    .split("\n")
    .map(
      (line) =>
        `<span class="line"><span data-token="" style="--shiki-light:#d73a49">${line}</span></span>`,
    );
  return `<pre class="shiki" style="--shiki-light:#111111"><code>${lines.join("\n")}</code></pre>`;
}

function rowTexts(host: HTMLElement): string[] {
  return [...host.querySelectorAll("code > span > span:last-child")].map((cell) =>
    (cell.textContent ?? "").replace(/\n$/u, ""),
  );
}

function gutter(host: HTMLElement): string[] {
  return [...host.querySelectorAll("code > span > span[aria-hidden='true']")].map(
    (cell) => cell.textContent ?? "",
  );
}
