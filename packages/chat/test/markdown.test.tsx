// @vitest-environment jsdom
// Pi's markdown view: sanitized, fetch-free (#972), highlighted on demand and stable while it streams.
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { describe, expect, test, vi } from "vitest";
import { Markdown, panelHighlighter, PanelHighlighterContext } from "../src/markdown";

type HighlighterHost = HTMLDivElement & { karstLoadHighlighter?: () => Promise<unknown> };

/** A panel host whose highlighter wraps escaped source in a Shiki-shaped block. */
function highlightedHost(): HighlighterHost {
  const host: HighlighterHost = document.createElement("div");
  host.setAttribute("data-helm", "");
  host.karstLoadHighlighter = async () => ({
    highlightCode: async (source: string, language: string) => {
      const escaped = source.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      return `<pre class="shiki" data-language="${language}"><code><span>${escaped}</span></code></pre>`;
    },
  });
  return host;
}

function mount(
  host: HTMLElement,
  text: () => string,
  final: () => boolean = () => true,
): () => void {
  const dispose = render(
    () => (
      <PanelHighlighterContext value={panelHighlighter}>
        <Markdown text={text()} final={final()} />
      </PanelHighlighterContext>
    ),
    host,
  );
  flush();
  return dispose;
}

const ready = (host: ParentNode) => host.querySelector("[data-markdown-state='ready']");

describe("safety", () => {
  test("sanitizes model HTML through final insertion and preserves ordinary links", async () => {
    const host = document.createElement("div");
    const dispose = mount(
      host,
      () =>
        '<svg onload="window.__karstExecuted=1"></svg><a href="https://example.com/x" onclick="window.__karstExecuted=1">x</a>\n\n[site](https://example.com)',
    );
    await vi.waitFor(() =>
      expect(
        host.querySelector("[data-markdown-state='ready'] a[href='https://example.com']"),
      ).not.toBeNull(),
    );
    expect(host.querySelector("a[href='https://example.com/x']")).not.toBeNull();
    expect(host.querySelector("[onload], [onclick]")).toBeNull();
    expect((window as Window & { __karstExecuted?: number }).__karstExecuted).toBeUndefined();
    expect(host.querySelector("a[href='https://example.com']")?.getAttribute("rel")).toContain(
      "noopener",
    );
    dispose();
  });

  test("every link opens in a new tab, so none navigates the document Helm shares", async () => {
    const host = document.createElement("div");
    const dispose = mount(
      host,
      () =>
        '[relative](notes/today) [path](/orders/1) <a href="/x" target="_top">raw</a>\n\n![shot](/files/shot.png)',
    );
    await vi.waitFor(() => expect(ready(host)?.querySelectorAll("a")).toHaveLength(4));
    for (const href of ["notes/today", "/orders/1", "/x", "/files/shot.png"]) {
      const anchor = host.querySelector(`a[href='${href}']`)!;
      expect(anchor.getAttribute("target")).toBe("_blank");
      expect(anchor.getAttribute("rel")?.split(" ")).toEqual(
        expect.arrayContaining(["noopener", "noreferrer"]),
      );
    }
    dispose();
  });

  test("image markdown renders as a link and makes no image request (#972)", async () => {
    const host = highlightedHost();
    const dispose = mount(
      host,
      () =>
        '![chart](https://cdn.example.test/chart.png "Chart")\n\n<img src="https://cdn.example.test/raw.png" alt="raw">',
    );
    await vi.waitFor(() =>
      expect(host.querySelector("a[href='https://cdn.example.test/chart.png']")).not.toBeNull(),
    );
    const link = host.querySelector("a[href='https://cdn.example.test/chart.png']")!;
    expect(link.textContent).toBe("chart");
    expect(link.getAttribute("rel")).toContain("noopener");
    // No <img> element exists, so the document has nothing to fetch, including from raw HTML.
    expect(host.querySelector("img")).toBeNull();
    expect(ready(host)?.querySelectorAll("p")).toHaveLength(1);
    dispose();
  });

  test.each([
    [
      "video poster",
      '<video poster="https://cdn.example.test/p.png" src="https://cdn.example.test/v.mp4"></video>',
    ],
    ["audio", '<audio src="https://cdn.example.test/a.mp3"></audio>'],
    ["source and picture", '<picture><source srcset="https://cdn.example.test/s.png"></picture>'],
    ["input image", '<input type="image" src="https://cdn.example.test/i.png">'],
    [
      "object and embed",
      '<object data="https://cdn.example.test/o"></object><embed src="https://cdn.example.test/e">',
    ],
    ["track", '<video><track src="https://cdn.example.test/t.vtt"></video>'],
    ["style url", '<p style="background:url(https://cdn.example.test/b.png)">x</p>'],
    [
      "style image-set",
      "<p style=\"background-image:image-set('https://cdn.example.test/b.png' 1x)\">x</p>",
    ],
    ["style escaped url", '<p style="background:\\75rl(https://cdn.example.test/b.png)">x</p>'],
    [
      "style comment and case",
      '<p style="background:U/**/RL (https://cdn.example.test/b.png)">x</p>',
    ],
    [
      "background attribute",
      '<table background="https://cdn.example.test/b.png"><tr><td>x</td></tr></table>',
    ],
  ])("raw HTML cannot fetch: %s (#972)", async (_name, html) => {
    const host = document.createElement("div");
    const dispose = mount(host, () => `${html}\n\nafter`);
    await vi.waitFor(() => expect(ready(host)).not.toBeNull());
    expect(ready(host)!.textContent).toContain("after");
    expect(
      ready(host)!.querySelector("img, video, audio, source, track, picture, input, object, embed"),
    ).toBeNull();
    expect(ready(host)!.innerHTML).not.toContain("cdn.example.test");
    dispose();
  });

  test("Shiki inline colour styles survive the fetch-style filter", async () => {
    const host = highlightedHost();
    host.karstLoadHighlighter = async () => ({
      highlightCode: async () =>
        '<pre class="shiki" style="background-color:#fff;color:#000"><code><span style="color:#d73a49">const</span></code></pre>',
    });
    const dispose = mount(host, () => "```ts\nconst\n```");
    await vi.waitFor(() => expect(host.querySelector("pre.shiki span[style]")).not.toBeNull());
    expect(host.querySelector("pre.shiki span")?.getAttribute("style")).toContain("color:#d73a49");
    expect(host.querySelector("pre.shiki")?.getAttribute("style")).toContain(
      "background-color:#fff",
    );
    dispose();
  });
});

describe("highlighting", () => {
  test("highlights supported web code labels and escapes unknown code", async () => {
    const examples = [
      ["bash", "echo hello"],
      ["css", ".item { color: red; }"],
      ["html", "<script>alert(1)</script>"],
      ["javascript", "const value = 1;"],
      ["json", '{"value": 1}'],
      ["jsx", "const value = <b>hello</b>;"],
      ["md", "# Heading"],
      ["markdown", "**bold**"],
      ["tsx", "const value: number = 1;"],
      ["typescript", "const value: number = 1;"],
    ] as const;
    const fenced = examples
      .map(([language, source]) => `\`\`\`${language}\n${source}\n\`\`\``)
      .join("\n\n");
    const host = highlightedHost();
    const dispose = mount(
      host,
      () => `${fenced}\n\n\`\`\`unknown-language\n<script>alert(1)</script>\n\`\`\``,
    );
    await vi.waitFor(() =>
      expect(host.querySelectorAll("[data-markdown-state='ready'] pre")).toHaveLength(
        examples.length + 1,
      ),
    );
    const highlighted = [...host.querySelectorAll("[data-markdown-state='ready'] pre.shiki")];
    expect(highlighted).toHaveLength(examples.length);
    for (const [index, [language, source]] of examples.entries()) {
      expect(highlighted[index]?.textContent?.trimEnd()).toBe(source);
      expect(highlighted[index]?.getAttribute("data-language")).toBe(
        language === "md" ? "markdown" : language,
      );
      expect(highlighted[index]?.querySelector("span")).not.toBeNull();
    }
    const unknown = host.querySelector("[data-markdown-state='ready'] pre:not(.shiki)");
    expect(unknown?.textContent?.trimEnd()).toBe("<script>alert(1)</script>");
    expect(host.querySelector("script")).toBeNull();
    dispose();
  });

  test("without a provided highlighter, code highlights through the catalog's own Shiki", async () => {
    // An application chat: no `[data-helm]` ancestor and no provider above the markdown.
    const host = document.createElement("div");
    const dispose = render(() => <Markdown text={"```ts\nconst value = 1;\n```"} />, host);
    flush();
    await vi.waitFor(
      () =>
        expect(
          host.querySelector(
            "[data-markdown-state='ready'] pre.shiki span[style*='--shiki-light']",
          ),
        ).not.toBeNull(),
      { timeout: 10_000 },
    );
    expect(host.querySelector("pre.shiki")?.textContent?.trimEnd()).toBe("const value = 1;");
    dispose();
  });

  test("unknown code fences do not load the highlighter module", async () => {
    const host: HighlighterHost = document.createElement("div");
    host.setAttribute("data-helm", "");
    const loadHighlighter = vi.fn(async () => ({ highlightCode: async () => "" }));
    host.karstLoadHighlighter = loadHighlighter;
    const dispose = mount(host, () => "```future-language\n<script>alert(1)</script>\n```");
    await vi.waitFor(() =>
      expect(host.querySelector("[data-markdown-state='ready'] pre")?.textContent?.trimEnd()).toBe(
        "<script>alert(1)</script>",
      ),
    );
    expect(loadHighlighter).not.toHaveBeenCalled();
    expect(host.querySelector("script")).toBeNull();
    dispose();
  });
});

describe("streaming", () => {
  test("repairs an open code fence provisionally, then replaces it with final highlighted markdown", async () => {
    const [text, setText] = createSignal("```ts\nconst value = 1");
    const [final, setFinal] = createSignal(false);
    const host = highlightedHost();
    const dispose = mount(host, text, final);
    await vi.waitFor(() =>
      expect(host.querySelector("pre code")?.textContent).toContain("const value = 1"),
    );
    setText("```ts\nconst value = 1;\n```\n\n**Ready**");
    setFinal(true);
    flush();
    await vi.waitFor(() => {
      expect(host.querySelector("[data-markdown-state='ready'] pre.shiki")?.textContent).toContain(
        "const value = 1;",
      );
      expect(host.querySelector("strong")?.textContent).toBe("Ready");
    });
    dispose();
  });

  test("retains a completed block and its selection while a later block streams", async () => {
    const [text, setText] = createSignal("**Pinned**\n\nsecond");
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = mount(host, text, () => false);
    await vi.waitFor(() =>
      expect(host.querySelector("[data-markdown-state='ready'] strong")?.textContent).toBe(
        "Pinned",
      ),
    );
    const strong = host.querySelector("strong")!;
    const node = strong.firstChild!;
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, 6);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    setText("**Pinned**\n\nsecond block grew");
    flush();
    await vi.waitFor(() => expect(host.textContent).toContain("second block grew"));
    expect(host.querySelector("strong")).toBe(strong);
    expect(selection.anchorNode).toBe(node);
    expect(selection.toString()).toBe("Pinned");
    selection.removeAllRanges();
    dispose();
    host.remove();
  });
});
