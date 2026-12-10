// Solid 2 port of opencode's pinned markdown view, first in Helm and now the catalog's Markdown.
// Provenance and MIT notice: ../../vendor/opencode-markdown/README.md and LICENSE. Class names
// are literal for the catalog and Helm stylesheet scanners.

import type { JSX } from "@solidjs/web";
import { createEffect, onCleanup } from "solid-js";
import DOMPurify, { type Config } from "dompurify";
import { Marked, type Tokens } from "marked";
import morphdom from "morphdom";

import {
  catalogHighlighter,
  codeLanguage,
  escapeHtml,
  type CodeHighlighterLoader,
} from "../lib/code-highlighter";
import { headingVariants, opensNewTab } from "../lib/prose";
import { cn } from "../lib/utils";
import { completedProjection } from "../vendor/opencode-markdown/markdown-projection";
import { project, type Block, type Projection } from "../vendor/opencode-markdown/markdown-stream";

/** `load` renders images; `link` renders them as links and removes everything that fetches on render (#972). */
type MarkdownImages = "load" | "link";

type MarkdownProps = {
  readonly text: string;
  /** `false` while `text` is still streaming: unfinished syntax is repaired provisionally. Default true. */
  readonly final?: boolean;
  readonly images?: MarkdownImages;
  readonly highlighter?: CodeHighlighterLoader;
  readonly class?: string;
};

/** Image as a link: the `link` policy's renderer. */
function imageLink({ href, title, text }: Tokens.Image): string {
  const label = title == null ? "" : ` title="${escapeHtml(title)}"`;
  return `<a href="${escapeHtml(href)}"${label}>${escapeHtml(text === "" ? href : text)}</a>`;
}

const parsers: Record<MarkdownImages, Marked> = {
  load: new Marked(),
  link: new Marked({ renderer: { image: imageLink } }),
};

const baseSanitize = {
  USE_PROFILES: { html: true, mathMl: true },
  SANITIZE_NAMED_PROPS: true,
  FORBID_CONTENTS: ["style", "script"],
  ADD_TAGS: ["svg", "path"],
  // No `target`: `decorate` sets it after sanitizing.
  ADD_ATTR: ["d", "viewBox", "preserveAspectRatio", "xmlns"],
} satisfies Config;

/** A `<style>` element would restyle the whole page; Markdown has no use for form controls. */
const baseForbiddenTags = ["style", "form", "input", "button", "textarea", "select"];

const sanitizeConfigs: Record<MarkdownImages, Config> = {
  // Images and other fetching tags and styles load.
  load: { ...baseSanitize, FORBID_TAGS: baseForbiddenTags },
  // Tags and attributes that fetch a resource on render: nothing loads (#972).
  link: {
    ...baseSanitize,
    FORBID_TAGS: [
      ...baseForbiddenTags,
      "img",
      "video",
      "audio",
      "source",
      "track",
      "picture",
      "object",
      "embed",
    ],
    FORBID_ATTR: ["poster", "background", "srcset"],
  },
};

/** A style value that can fetch: `url(` or `image-set(` once CSS escapes, comments and whitespace are undone. */
function styleFetches(value: string): boolean {
  const plain = value
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/\\(.)/g, "$1")
    // oxlint-disable-next-line eslint/no-control-regex -- control characters are stripped so an obfuscated url( is still found
    .replace(/[\s\u0000-\u001f]+/g, "")
    .toLowerCase();
  return plain.includes("url(") || plain.includes("image-set(");
}

/**
 * Attributes the renderer owns (`data-markdown-*`: blocks, table frames, copy actions). Markdown
 * cannot plant one, so no copy action attaches to a frame or a table the text wrote itself.
 */
function dropOwnedData(_node: Element, data: { attrName: string; keepAttr: boolean }): void {
  if (data.attrName.startsWith("data-markdown-")) data.keepAttr = false;
}

function dropFetchingStyle(
  _node: Element,
  data: { attrName: string; attrValue: string; keepAttr: boolean },
): void {
  if (data.attrName === "style" && styleFetches(data.attrValue)) data.keepAttr = false;
}

/**
 * The classes per element. Headings take Heading's scale (`lib/prose.ts`; h5 and h6 as h4); chat's
 * wrapper sets its own compact sizes. The rest: every block 12 px apart, lists indented 24 px with
 * 4 px between items, a quote behind a 2 px strong rule in muted text, bordered inline code, links
 * underlined in the muted color, tables in a ringed frame that scrolls sideways (each column at
 * least 112 px). Paragraphs and lists take the container's size and line height.
 */
const elementClasses: Readonly<Record<string, string>> = {
  h1: `${headingVariants({ level: 1 })} my-3`,
  h2: `${headingVariants({ level: 2 })} my-3`,
  h3: `${headingVariants({ level: 3 })} my-3`,
  h4: `${headingVariants({ level: 4 })} my-3`,
  h5: `${headingVariants({ level: 4 })} my-3`,
  h6: `${headingVariants({ level: 4 })} my-3`,
  p: "my-3 [li>&]:my-0",
  blockquote: "my-3 border-s-2 border-input ps-3 text-muted-foreground",
  a: "rounded-xs font-medium underline decoration-muted-foreground decoration-1 underline-offset-2 hover:decoration-current focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
  ul: "my-3 list-disc ps-6 [li>&]:mt-1 [li>&]:mb-0 [&_ul]:list-[circle]",
  ol: "my-3 list-decimal ps-6 [li>&]:mt-1 [li>&]:mb-0",
  li: "mt-1",
  pre: "my-3 overflow-x-auto rounded-md border bg-background px-3 py-2 font-mono text-xs leading-[20px] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
  hr: "my-3 h-px border-0 bg-input",
  table: "w-full border-collapse bg-background",
  th: "border-e border-b bg-popover px-3 py-2 text-start align-top font-medium text-muted-foreground last:border-e-0 [unicode-bidi:plaintext] [&[align=center]]:text-center [&[align=right]]:text-right",
  td: "border-e border-b px-3 py-2 text-start align-top last:border-e-0 [unicode-bidi:plaintext] [&[align=center]]:text-center [&[align=right]]:text-right [tbody>tr:last-child>&]:border-b-0",
  img: "max-h-[360px] max-w-full rounded-md object-contain",
};

/** Inline code, outside a `<pre>`. */
const inlineCode = "rounded-xs border bg-card px-1 py-0.5 font-mono text-sm";

/**
 * The frame a table sits in: a named group that scrolls sideways and takes keyboard focus (a group,
 * not a region: a chat holds many tables and landmarks need distinct names), then a row of copy
 * actions under it (`settleTables`). Framed on the sanitized block, never inside the HTML that is
 * sanitized, so sanitizing again cannot strip or double it. Cells take their own direction
 * (`dir="auto"` from `decorate`, plaintext bidi from their classes).
 */
function frameTable(table: HTMLTableElement, block: Element): void {
  const styled = styledByText(table, block);
  const columns = table.querySelector("tr")?.children.length ?? 1;
  table.style.minWidth = `${columns * 7}rem`;
  const frame = document.createElement("div");
  frame.dataset.markdownTable = "";
  if (styled) frame.dataset.markdownTableStyled = "";
  frame.className = "my-3 w-full min-w-0";
  const scroll = document.createElement("div");
  scroll.dataset.markdownTableScroll = "";
  scroll.setAttribute("role", "group");
  scroll.setAttribute("aria-label", "Data table");
  scroll.tabIndex = 0;
  scroll.className =
    "w-full min-w-0 overflow-x-auto overscroll-x-contain rounded-md ring-1 ring-foreground/10 focus-visible:outline-none focus-visible:ring-ring";
  table.replaceWith(frame);
  scroll.append(table);
  frame.append(scroll);
}

/**
 * Whether the text's own markup could hide `table`: it or an ancestor up to `block` (exclusive)
 * carries `hidden`, `style` or a class `decorate` did not add. Read before framing, on the block
 * not yet in the page. Only such a table's style is read once it is (`settleTables`).
 */
function styledByText(table: Element, block: Element): boolean {
  for (let at: Element | null = table; at !== null && at !== block; at = at.parentElement) {
    if (at.hasAttribute("hidden") || at.hasAttribute("style")) return true;
    const own = new Set((elementClasses[at.localName] ?? "").split(" "));
    if ([...at.classList].some((name) => !own.has(name))) return true;
  }
  return false;
}

/** The copy-action rows this module made. Sanitized HTML holds no button, so none is forged. */
const actionBars = new WeakSet<Node>();

/** An element that is laid out: not `hidden`, not `display: none`. */
function laidOut(element: Element): boolean {
  if (element.hasAttribute("hidden")) return false;
  return element.ownerDocument.defaultView?.getComputedStyle(element).display !== "none";
}

/** Whether `element`'s computed `visibility` (inherited) shows it. */
function visible(element: Element): boolean {
  const visibility = element.ownerDocument.defaultView?.getComputedStyle(element).visibility;
  return visibility !== "hidden" && visibility !== "collapse";
}

/**
 * Whether a cell of a live table shows, by computed style: it and every row and row group up to
 * `table` are laid out, and its own `visibility` (inherited through them) shows it.
 */
function cellShown(cell: Element, table: Element): boolean {
  for (let at: Element | null = cell; at !== null && at !== table; at = at.parentElement)
    if (!laidOut(at)) return false;
  return visible(cell);
}

/** A text node's text unless its element is invisible (`visibility` inherits). */
function visibleText(node: Node): string {
  const parent = node.parentElement;
  const style = parent?.ownerDocument.defaultView?.getComputedStyle(parent);
  if (style?.visibility === "hidden" || style?.visibility === "collapse") return "";
  return node.textContent ?? "";
}

/**
 * A cell's text as shown, like `innerText`: hidden content left out, each run of white space one
 * space, a line break a newline.
 */
function cellText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return visibleText(node).replace(/\s+/g, " ");
  if (!(node instanceof Element) || !laidOut(node)) return "";
  if (node.localName === "br") return "\n";
  return [...node.childNodes].map(cellText).join("");
}

/** A code span whose backtick fence is longer than any run inside it (CommonMark 6.1). */
function codeSpan(text: string): string {
  const content = text.replace(/\n/g, " ");
  const longest = Math.max(0, ...[...content.matchAll(/`+/g)].map((run) => run[0].length));
  const fence = "`".repeat(longest + 1);
  // Reading strips one space from each side: pad text that starts or ends with a backtick, or
  // with a space on both sides.
  const spaced =
    content.length > 1 && content.startsWith(" ") && content.endsWith(" ") && content.trim() !== "";
  const pad = content.startsWith("`") || content.endsWith("`") || spaced ? " " : "";
  return `${fence}${pad}${content}${pad}${fence}`;
}

/** A link or image destination, in angle brackets when it holds spaces or parentheses. */
function destination(href: string): string {
  return /[\s()<>]/.test(href) ? `<${href.replace(/</g, "%3C").replace(/>/g, "%3E")}>` : href;
}

/**
 * Text that Markdown would read as syntax, escaped: emphasis, code, link and HTML marks, an `&` that
 * would start an entity, and a closing `!` that a following link would turn into an image.
 */
function escapeMarkdownText(text: string): string {
  return text
    .replace(/[\\`*_[\]~<]/g, "\\$&")
    .replace(/&(?=#?[0-9A-Za-z]+;)/g, "\\&")
    .replace(/!$/, "\\!");
}

const INLINE_MARKS: Readonly<Record<string, string>> = {
  strong: "**",
  b: "**",
  em: "*",
  i: "*",
  del: "~~",
  s: "~~",
};

/**
 * A cell as inline Markdown again, from what it shows: emphasis, code, links and images keep their
 * syntax, and text that Markdown would read as syntax is escaped.
 */
function cellMarkdown(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE)
    return escapeMarkdownText(visibleText(node).replace(/\s+/g, " "));
  if (!(node instanceof Element) || !laidOut(node)) return "";
  const inner = (): string => [...node.childNodes].map(cellMarkdown).join("");
  const tag = node.localName;
  if (tag === "br") return "<br>";
  if (tag === "code") return codeSpan(cellText(node));
  if (tag === "a") return `[${inner()}](${destination(node.getAttribute("href") ?? "")})`;
  if (tag === "img") {
    const alt = escapeMarkdownText(node.getAttribute("alt") ?? "");
    return `![${alt}](${destination(node.getAttribute("src") ?? "")})`;
  }
  const mark = INLINE_MARKS[tag];
  return mark === undefined ? inner() : `${mark}${inner()}${mark}`;
}

/** One cell of a shown row: its value in the format being copied, and the column alignment it declares. */
type CopiedCell = { readonly value: string; readonly align: string | null };

/**
 * The table's rows as one format reads them. A row is copied when at least one of its cells shows
 * by computed style (`cellShown`: the `hidden` attribute, inline styles and classes alike), so a
 * row or row group the text hid is skipped and never becomes the header.
 */
function copiedRows(table: HTMLTableElement, read: (cell: Node) => string): CopiedCell[][] {
  const rows: CopiedCell[][] = [];
  for (const row of table.rows) {
    const cells = [...row.cells];
    if (!cells.some((cell) => cellShown(cell, table))) continue;
    rows.push(cells.map((cell) => ({ value: read(cell), align: cell.getAttribute("align") })));
  }
  return rows;
}

/** The GFM delimiter for a header cell's `align`; anything but center or right is left-aligned. */
function delimiter(align: string | null): string {
  switch (align) {
    case "center":
      return ":---:";
    case "right":
      return "---:";
    default:
      return "---";
  }
}

const pipeLine = (parts: readonly string[]): string => `| ${parts.join(" | ")} |`;

/** GFM: the first copied row is the header and its alignments make the delimiter line under it. */
function writeGfm(rows: readonly (readonly CopiedCell[])[]): string {
  const lines = rows.map((cells) =>
    pipeLine(cells.map(({ value }) => value.trim().replaceAll("|", "\\|"))),
  );
  if (rows[0] !== undefined)
    lines.splice(1, 0, pipeLine(rows[0].map(({ align }) => delimiter(align))));
  return lines.join("\n");
}

/** A cell a spreadsheet would run as a formula (OWASP CSV injection). */
const FORMULA_START = /^[=+\-@\t\r]/;

/**
 * One CSV record (RFC 4180). A value a spreadsheet would read as a formula gets a leading `'`, so it
 * shows instead of running; a value holding a comma, a quote or a line break is quoted.
 */
function csvRecord(cells: readonly CopiedCell[]): string {
  const fields: string[] = [];
  for (const { value } of cells) {
    let field = value.trim();
    if (FORMULA_START.test(field)) field = `'${field}`;
    fields.push(/[",\r\n]/.test(field) ? `"${field.replaceAll('"', '""')}"` : field);
  }
  return fields.join(",");
}

const writeCsv = (rows: readonly (readonly CopiedCell[])[]): string =>
  rows.map(csvRecord).join("\n");

/** Each copy action: its resting label, how it reads a cell, and how it writes the rows. */
const TABLE_FORMATS = {
  markdown: { label: "Copy as Markdown", read: cellMarkdown, write: writeGfm },
  csv: { label: "Copy as CSV", read: cellText, write: writeCsv },
} as const;

type TableFormat = keyof typeof TABLE_FORMATS;

/** How long "Copied" or "Copy failed" stays before the button shows its label again. */
const COPY_RESULT_MS = 1_500;

/** The class each icon slot takes: the shown one is full size and sharp, the other small and blurred. */
const ICON_SLOT =
  "absolute inset-0 grid scale-[0.3] place-items-center opacity-0 blur-[3px] transition-[opacity,filter,scale] duration-220 ease-out data-[visible]:scale-100 data-[visible]:opacity-100 data-[visible]:blur-none";

/** Lucide's copy and check (ISC, ../LICENSE.lucide) at 12 px. */
const ICON_SVG_OPEN =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="size-3">';
const COPY_GLYPH = `${ICON_SVG_OPEN}<rect x="8" y="8" width="14" height="14" rx="2"></rect><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"></path></svg>`;
const CHECK_GLYPH = `${ICON_SVG_OPEN}<path d="M20 6 9 17l-5-5"></path></svg>`;

/**
 * The markup every copy action is cloned from: a 25 px ghost button holding the two icon slots
 * (`data-copy-icon`: `idle` or `done`) and a polite live caption. It is the module's own constant,
 * parsed once, so nothing from the Markdown reaches it.
 */
let copyButtonTemplate: HTMLTemplateElement | undefined;
function copyButtonFor(format: TableFormat): HTMLButtonElement {
  if (copyButtonTemplate === undefined) {
    copyButtonTemplate = document.createElement("template");
    copyButtonTemplate.innerHTML = `<button type="button" class="relative inline-flex h-[25px] shrink-0 cursor-pointer items-center gap-[5px] rounded-[calc(var(--radius)-3px)] px-[6px] text-xs leading-4 font-medium text-muted-foreground transition-[color,background-color,box-shadow,scale] duration-120 ease-out hover:bg-[color-mix(in_oklab,var(--color-secondary),var(--color-foreground)_5%)] hover:text-foreground hover:ring-1 hover:ring-input focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring active:scale-[0.955] after:absolute after:top-1/2 after:left-1/2 after:size-10 after:-translate-1/2"><span aria-hidden="true" class="relative grid size-3 place-items-center"><span data-copy-icon="idle" data-visible="" class="${ICON_SLOT}">${COPY_GLYPH}</span><span data-copy-icon="done" class="${ICON_SLOT}">${CHECK_GLYPH}</span></span><span aria-live="polite"></span></button>`;
  }
  const button = copyButtonTemplate.content.firstElementChild!.cloneNode(true) as HTMLButtonElement;
  button.dataset.markdownCopy = format;
  button.lastElementChild!.textContent = TABLE_FORMATS[format].label;
  return button;
}

/** Pending "back to the label" timers, per copy action. */
const labelTimers = new WeakMap<HTMLButtonElement, ReturnType<typeof setTimeout>>();

/** Shows `outcome` on a copy action (`undefined`: its label), and with an outcome, its label again after `COPY_RESULT_MS`. */
function showOutcome(
  button: HTMLButtonElement,
  format: TableFormat,
  outcome?: "Copied" | "Copy failed",
): void {
  clearTimeout(labelTimers.get(button));
  const done = outcome === "Copied";
  for (const slot of button.querySelectorAll("[data-copy-icon]"))
    slot.toggleAttribute("data-visible", (slot.getAttribute("data-copy-icon") === "done") === done);
  button.lastElementChild!.textContent = outcome ?? TABLE_FORMATS[format].label;
  if (outcome !== undefined)
    labelTimers.set(
      button,
      setTimeout(() => showOutcome(button, format), COPY_RESULT_MS),
    );
}

/**
 * The Markdown root's click listener for every copy action under it. The table is read at click
 * time, so a table that grew while streaming copies as it now shows; the outcome shows once the
 * clipboard write settles.
 */
function onCopyClick(event: MouseEvent): void {
  const button = (event.target as Element | null)?.closest<HTMLButtonElement>(
    "button[data-markdown-copy]",
  );
  const format = button?.dataset.markdownCopy;
  if (button == null || !actionBars.has(button.parentElement!)) return;
  if (format !== "markdown" && format !== "csv") return;
  const table = button.closest("[data-markdown-table]")?.querySelector("table");
  if (table == null) return;
  clearTimeout(labelTimers.get(button));
  const { read, write } = TABLE_FORMATS[format];
  const text = write(copiedRows(table, read));
  const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  const written =
    clipboard === undefined ? Promise.reject(new Error("no clipboard")) : clipboard.writeText(text);
  void written.then(
    () => showOutcome(button, format, "Copied"),
    () => showOutcome(button, format, "Copy failed"),
  );
}

/**
 * Adds Copy as Markdown and Copy as CSV under each framed table in `block` that has none, and hides
 * them for a table the text's markup hides. They are built on the live DOM, never in the HTML that
 * is sanitized: the sanitizer still removes every button the Markdown itself writes, and sanitizing
 * again cannot duplicate them. The frame stays, so a streaming table morphs in place whatever its
 * style. Only a table whose markup could hide it (`styledByText`) has its style read, once the block
 * is in the page, so a class hides it as an inline style or `hidden` does:
 *
 * - not laid out (`display: none`): the frame is hidden too, as it holds nothing;
 * - invisible while the Markdown itself shows: the frame keeps the table's space, and its ring and
 *   copy actions are invisible with it. Judged against the Markdown, since `visibility` inherits:
 *   a Markdown mounted inside an invisible container hides nothing of its own.
 */
function settleTables(block: Element, markdown: Element): void {
  for (const frame of block.querySelectorAll<HTMLElement>("[data-markdown-table]")) {
    if (frame.dataset.markdownTableStyled !== undefined) {
      const table = frame.querySelector("table");
      frame.style.visibility = "";
      frame.hidden = table === null || !laidOut(table);
      if (table !== null && !frame.hidden && !visible(table) && visible(markdown))
        frame.style.visibility = "hidden";
    }
    if ([...frame.children].some((child) => actionBars.has(child))) continue;
    const bar = document.createElement("div");
    bar.dataset.markdownTableActions = "";
    bar.className = "mt-1 flex justify-end gap-1";
    bar.append(copyButtonFor("markdown"), copyButtonFor("csv"));
    actionBars.add(bar);
    frame.append(bar);
  }
}

/**
 * Prose classes; code scroll areas take keyboard focus. Links follow the Link rule under `load`;
 * under `link` every link opens in a new tab, so none navigates the document a host panel shares.
 */
function decorate(root: DocumentFragment, images: MarkdownImages): void {
  root.querySelectorAll("*").forEach((element) => {
    const tag = element.localName;
    const classes =
      tag === "code" ? (element.closest("pre") === null ? inlineCode : "") : elementClasses[tag];
    if (classes) element.classList.add(...classes.split(" "));
    if (tag === "pre") element.setAttribute("tabindex", "0");
    if (tag === "th" || tag === "td") element.setAttribute("dir", "auto");
    if (tag !== "a") return;
    if (images === "link" || opensNewTab(element.getAttribute("href") ?? undefined))
      element.setAttribute("target", "_blank");
    if (element.getAttribute("target") === "_blank") {
      const rel = new Set((element.getAttribute("rel") ?? "").split(/\s+/).filter(Boolean));
      rel.add("noopener");
      rel.add("noreferrer");
      element.setAttribute("rel", [...rel].join(" "));
    }
  });
}

function sanitize(html: string, images: MarkdownImages): string {
  if (!DOMPurify.isSupported) return "";
  // DOMPurify hooks live on the shared instance: install for this synchronous call only.
  DOMPurify.addHook("uponSanitizeAttribute", dropOwnedData);
  if (images === "link") DOMPurify.addHook("uponSanitizeAttribute", dropFetchingStyle);
  let safe: string;
  try {
    safe = DOMPurify.sanitize(html, sanitizeConfigs[images]) as string;
  } finally {
    if (images === "link") DOMPurify.removeHook("uponSanitizeAttribute", dropFetchingStyle);
    DOMPurify.removeHook("uponSanitizeAttribute", dropOwnedData);
  }
  // Keep the class and target/rel rules at the final insertion boundary.
  const template = document.createElement("template");
  template.innerHTML = safe;
  decorate(template.content, images);
  return template.innerHTML;
}

type Render = {
  readonly images: MarkdownImages;
  readonly loadHighlighter: () => ReturnType<CodeHighlighterLoader>;
};

async function codeHtml(
  source: string,
  rawLanguage: string | undefined,
  render: Render,
): Promise<string> {
  const selected = codeLanguage(rawLanguage);
  const plain = `<pre><code>${escapeHtml(source)}</code></pre>`;
  if (selected === "text") return plain;
  try {
    const highlighter = await render.loadHighlighter();
    if (highlighter === undefined) return plain;
    return sanitize(await highlighter.highlightCode(source, selected), render.images);
  } catch {
    return plain;
  }
}

/** The fenced code blocks in sanitized HTML that a highlighter colors: a supported language. */
function highlightable(root: ParentNode): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>("pre:has(> code)")].filter((pre) => {
    const tag = [...pre.querySelector("code")!.classList].find((item) =>
      item.startsWith("language-"),
    );
    return codeLanguage(tag?.slice("language-".length)) !== "text";
  });
}

/**
 * A block as far as it renders at once: its Markdown parsed and sanitized, its code not yet
 * highlighted. `highlight`: code in it waits for the highlighter. Highlighting keeps a code block's
 * box, so a block that shows this first keeps its height when its highlighted HTML replaces it.
 */
function plainBlock(
  block: Block,
  images: MarkdownImages,
): { readonly html: string; readonly highlight: boolean } {
  if (block.mode === "code")
    return {
      html: `<pre><code>${escapeHtml(block.src)}</code></pre>`,
      highlight: codeLanguage(block.language) !== "text",
    };
  const html = sanitize(parsers[images].parse(block.src, { async: false }), images);
  // A language class on any `<code>`, whatever its attributes' order: every block that
  // `highlightable` finds is caught (a stray one only waits for nothing).
  const highlight = [...html.matchAll(/<code\b[^>]*\bclass="[^"]*\blanguage-([^"\s]+)/g)].some(
    (match) => codeLanguage(match[1]) !== "text",
  );
  return { html, highlight };
}

/** `plain` (`plainBlock`'s HTML) with its code highlighted. */
async function highlightedHtml(block: Block, plain: string, render: Render): Promise<string> {
  if (block.mode === "code") return codeHtml(block.src, block.language, render);
  const template = document.createElement("template");
  template.innerHTML = plain;
  await Promise.all(
    highlightable(template.content).map(async (pre) => {
      const code = pre.querySelector("code")!;
      const tag = [...code.classList].find((item) => item.startsWith("language-"));
      const html = await codeHtml(code.textContent ?? "", tag?.slice("language-".length), render);
      const holder = document.createElement("template");
      holder.innerHTML = sanitize(html, render.images);
      pre.replaceWith(...holder.content.childNodes);
    }),
  );
  return sanitize(template.innerHTML, render.images);
}

/** The block's source as text: what shows when it cannot be rendered. */
function sourceHtml(block: Block): string {
  if (block.mode === "code") return `<pre><code>${escapeHtml(block.src)}</code></pre>`;
  return `<p>${escapeHtml(block.src).replace(/\r\n?/g, "\n").replace(/\n/g, "<br>")}</p>`;
}

/** A slot's identity: its position and the block's mode. A slot of another identity is replaced, never morphed. */
const slotKey = (index: number, block: Block): string => `${index}:${block.mode}`;

/** The rendered slot at `index` when it has this block's identity. */
function slotFor(root: Element, index: number, block: Block): HTMLDivElement | undefined {
  const slot = root.children[index];
  return slot instanceof HTMLDivElement && slot.dataset.markdownKey === slotKey(index, block)
    ? slot
    : undefined;
}

/** What a block shows first: `plainBlock`, or its source as text when it cannot be parsed. */
function firstRendering(block: Block, images: MarkdownImages): ReturnType<typeof plainBlock> {
  try {
    return plainBlock(block, images);
  } catch {
    return { html: sourceHtml(block), highlight: false };
  }
}

function updateBlock(
  root: HTMLDivElement,
  index: number,
  block: Block,
  html: string,
  state: "pending" | "ready",
  images: MarkdownImages,
): void {
  const current = root.children[index];
  const same = slotFor(root, index, block);
  if (same?.dataset.markdownRaw === block.raw && same.dataset.markdownState === state) return;
  const next = document.createElement("div");
  next.dataset.markdownBlock = "";
  next.dataset.markdownKey = slotKey(index, block);
  next.dataset.markdownRaw = block.raw;
  next.dataset.markdownState = state;
  next.style.display = "contents";
  next.innerHTML = sanitize(html, images);
  // Outermost tables only: a table inside a cell copies with its cell.
  for (const table of next.querySelectorAll("table"))
    if (table.parentElement?.closest("table") == null) frameTable(table, next);
  if (same !== undefined) {
    morphdom(same, next, {
      onBeforeElUpdated: (from, to) => !from.isEqualNode(to),
      // A table's copy actions are not in the new HTML; they stay with their frame, with their
      // focus and their Copied label.
      onBeforeNodeDiscarded: (node) => !actionBars.has(node),
    });
    settleTables(same, root);
    return;
  }
  if (current === undefined) root.append(next);
  else current.replaceWith(next);
  settleTables(next, root);
}

/** Sanitized Markdown that grows in place while `text` streams. */
const Markdown = (props: MarkdownProps): JSX.Element => {
  let root: HTMLDivElement | undefined;
  let previous: Projection | undefined;
  let rendered: MarkdownImages | undefined;
  let generation = 0;
  let disposed = false;
  /** The run each shown slot's rendering came from. */
  const shownRun = new WeakMap<Element, number>();
  const show = (
    host: HTMLDivElement,
    index: number,
    block: Block,
    html: string,
    state: "pending" | "ready",
    run: number,
  ) => {
    updateBlock(host, index, block, html, state, rendered!);
    shownRun.set(host.children[index]!, run);
  };
  createEffect(
    () => ({
      text: props.text,
      final: props.final ?? true,
      images: props.images ?? "load",
      highlighter: props.highlighter ?? catalogHighlighter,
    }),
    ({ text, final, images, highlighter }) => {
      const host = root;
      if (host === undefined) return;
      const run = ++generation;
      // A policy change re-renders every block: kept blocks were sanitized under the old one.
      if (rendered !== images) host.replaceChildren();
      rendered = images;
      previous = final ? completedProjection(text) : project(previous, text, true);
      const blocks = previous.blocks.filter((block) => block.raw !== "");
      const render: Render = { images, loadHighlighter: () => highlighter(host) };
      // Each block shows its parsed rendering at once. One whose code waits for the highlighter
      // shows that as pending only when its slot is new; a slot shown before keeps its rendering
      // until the highlighted one lands, so streaming code never loses its color between chunks.
      // Morphed in place, a streaming table keeps its frame, scroll and copy actions (focus and
      // label too), and a block that mounts with finished text renders at its final height.
      for (let index = 0; index < blocks.length; index++) {
        const block = blocks[index]!;
        const slot = slotFor(host, index, block);
        const settled = slot?.dataset.markdownState === "ready";
        if (settled && slot.dataset.markdownRaw === block.raw) {
          // Current as of this run: an older rendering still in flight cannot replace it.
          shownRun.set(slot, run);
          continue;
        }
        const first = firstRendering(block, images);
        if (!first.highlight) {
          show(host, index, block, first.html, "ready", run);
          continue;
        }
        if (!settled) show(host, index, block, first.html, "pending", run);
        // Each highlighted block lands on its own. One that finishes after newer chunks still
        // lands when its slot's shown rendering is older, so a block whose highlighting is slower
        // than the stream keeps advancing instead of waiting for the stream to pause.
        void highlightedHtml(block, first.html, render)
          .catch(() => first.html)
          .then((html) => {
            if (disposed || rendered !== images) return;
            const target = slotFor(host, index, block);
            if (target !== undefined && (shownRun.get(target) ?? 0) <= run)
              show(host, index, block, html, "ready", run);
          });
      }
      while (host.children.length > blocks.length) host.lastElementChild?.remove();
    },
  );
  onCleanup(() => {
    disposed = true;
  });
  return (
    <div
      ref={(element: HTMLDivElement) => {
        root = element;
        element.addEventListener("click", onCopyClick);
      }}
      data-slot="markdown"
      dir="auto"
      class={cn(
        "min-w-0 break-words [&>:first-child>:first-child]:mt-0 [&>:last-child>:last-child]:mb-0",
        props.class,
      )}
    />
  );
};

export { Markdown };
export type { MarkdownImages, MarkdownProps };
