import type { JSX } from "@solidjs/web";
import Check from "@lucide/solid/icons/check";
import Copy from "@lucide/solid/icons/copy";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";

import {
  catalogHighlighter,
  codeLanguage,
  pathLanguage,
  type CodeHighlighterLoader,
} from "../lib/code-highlighter";
import {
  codeRows,
  highlightSources,
  placeHighlightedLines,
  type CodeMark,
  type CodeRow,
  type HighlightedRows,
} from "../lib/code-lines";
import { cn } from "../lib/utils";
import { Button } from "./button";

/**
 * A highlighter result and the rows and language it was made for. A row shows its line only while
 * the row's text, mark and side still match the row the result was made for, so a result for older
 * text never shows a line that changed.
 */
type Highlight = {
  readonly rows: readonly CodeRow[];
  readonly language: string;
  readonly result: HighlightedRows;
};

/** The character cap a compact block takes when `maxChars` is not given. */
const COMPACT_MAX_CHARS = 1600;

/** How long the button reads "Copied" after a successful copy. */
const COPIED_MS = 2000;

/**
 * Copy-to-clipboard with a "copied" flag that clears `COPIED_MS` after the last success. A
 * refused or missing clipboard leaves the flag alone. Call in a component, which owns the timer.
 */
function createClipboardCopy() {
  const [copied, setCopied] = createSignal(false);
  let clearTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(clearTimer));
  const copy = (text: string): void => {
    void navigator.clipboard?.writeText(text).then(
      () => {
        setCopied(true);
        clearTimeout(clearTimer);
        clearTimer = setTimeout(() => setCopied(false), COPIED_MS);
      },
      () => {},
    );
  };
  return { copied, copy };
}

/** The icon slot classes: a shown slot is full size and sharp, a hidden one small and blurred. */
const SWAP_SLOT_CLASS =
  "absolute inset-0 grid scale-[0.3] place-items-center opacity-0 blur-[3px] transition-[opacity,filter,scale] duration-220 ease-out data-[visible]:scale-100 data-[visible]:opacity-100 data-[visible]:blur-none";

/** One of the copy button's stacked icons; `shown` sets `data-visible`, which its classes animate. */
const IconSlot = (props: { shown: boolean; children: JSX.Element }): JSX.Element => (
  <span class={SWAP_SLOT_CLASS} data-visible={props.shown ? "" : undefined}>
    {props.children}
  </span>
);

/** A 25 px ghost button labelled Copy; after a copy its icon and label turn to a check, "Copied". */
const CodeCopyButton = (props: { copied: boolean; onCopy: () => void }): JSX.Element => (
  <Button
    variant="ghost"
    size="xs"
    class="h-[25px] shrink-0 gap-[5px] rounded-[calc(var(--radius)-3px)] px-[6px] hover:bg-[color-mix(in_oklab,var(--color-secondary),var(--color-foreground)_5%)] hover:ring-1 hover:ring-input active:scale-[0.955]"
    aria-label={props.copied ? "Copied" : "Copy code"}
    onClick={() => props.onCopy()}
  >
    <span aria-hidden="true" class="relative grid size-3 place-items-center">
      <IconSlot shown={!props.copied}>
        <Copy class="size-3" />
      </IconSlot>
      <IconSlot shown={props.copied}>
        <Check class="size-3" />
      </IconSlot>
    </span>
    <span>{props.copied ? "Copied" : "Copy"}</span>
  </Button>
);

/** A row's classes by its mark: a 2 px start border, tinted on a patch line and on `markLine`. */
const ROW_CLASS: Readonly<Record<CodeMark | "plain" | "line", string>> = {
  add: "flex min-w-0 border-s-2 border-success-foreground bg-success",
  remove: "flex min-w-0 border-s-2 border-destructive bg-error/40",
  plain: "flex min-w-0 border-s-2 border-transparent",
  line: "flex min-w-0 border-s-2 border-warning-foreground bg-warning",
};

/** The gutter sign of a marked row. */
const MARK_SIGN: Readonly<Record<CodeMark, string>> = { add: "+", remove: "−" };

type CodeLineProps = {
  readonly row: CodeRow;
  /** The row's highlighted HTML, once the highlighter has it. */
  readonly html: string | undefined;
  /** The gutter's text; `undefined`: the block has no gutter. */
  readonly gutter: string | undefined;
  readonly gutterWidth: string;
  /** Every row but the last ends in a newline, so a selection copies the lines apart. */
  readonly last: boolean;
  /** Soft-wrap the text; a continuation hangs two columns past the line's own indent. */
  readonly wrap: boolean;
  /** The block's `markLine`. */
  readonly marked: boolean;
};

/** Columns of a line's leading indent, a tab counting as the wrapped block's tab size, 2. */
function indentColumns(text: string): number {
  let columns = 0;
  for (const char of text) {
    if (char === " ") columns += 1;
    else if (char === "\t") columns += 2;
    else break;
  }
  return columns;
}

/**
 * A wrapped line's hanging indent: the text starts at the cell's padding while every continuation
 * starts `indent + 2` columns further in, past the line's own indent.
 */
function hangingIndent(text: string): JSX.CSSProperties {
  const hang = indentColumns(text) + 2;
  return {
    "padding-left": `calc(${hang}ch + 0.75rem)`,
    "text-indent": `-${hang}ch`,
  };
}

/** One code line: the gutter cell, then the text, highlighted once that is ready. */
const CodeLine = (props: CodeLineProps): JSX.Element => {
  const newline = () => (props.last ? "" : "\n");
  const hang = () => (props.wrap ? hangingIndent(props.row.text) : undefined);
  return (
    <span
      class={ROW_CLASS[props.marked ? "line" : (props.row.mark ?? "plain")]}
      data-mark={props.row.mark}
      data-line-marked={props.marked ? "" : undefined}
    >
      <Show when={props.gutter !== undefined}>
        <span
          aria-hidden="true"
          class="sticky start-0 shrink-0 select-none bg-background pe-2 text-end text-muted-foreground"
          style={{ width: props.gutterWidth }}
        >
          {props.gutter}
        </span>
      </Show>
      {props.html === undefined ? (
        <span
          class={cn(
            props.wrap
              ? "min-w-0 flex-1 whitespace-pre-wrap px-3 [overflow-wrap:anywhere]"
              : "whitespace-pre px-3",
            props.row.meta && "text-muted-foreground",
          )}
          style={hang()}
        >
          {props.row.text}
          {newline()}
        </span>
      ) : (
        <span
          class={
            props.wrap
              ? "min-w-0 flex-1 whitespace-pre-wrap px-3 [overflow-wrap:anywhere]"
              : "whitespace-pre px-3"
          }
          style={hang()}
          innerHTML={props.html + newline()}
        />
      )}
    </span>
  );
};

type CodeBlockProps = {
  /** Source text, shown verbatim; with `diff`, a patch. Copy always takes the whole of it. */
  readonly code: string;
  /** Highlighted: typescript (ts), tsx, javascript (js), jsx, json, css, html, bash (sh, shell), markdown (md). Others stay plain. */
  readonly language?: string;
  /** File path whose extension picks the language when `language` is not given. Not shown. */
  readonly path?: string;
  /** File name or title shown in a header above the code. */
  readonly title?: string;
  /** Short label shown before `title` in the header, such as "Before". */
  readonly label?: string;
  /** Show a line-number gutter. Ignored with `diff` or `mark`, whose gutter shows `+` and `−`. */
  readonly lineNumbers?: boolean;
  /**
   * `code` is a patch: each line's `+`, `-` or space prefix is removed and shown as a tinted mark in
   * the gutter; other lines (`@@`, `***`) stay plain.
   */
  readonly diff?: boolean;
  /**
   * Every line is added (`"add"`) or removed (`"remove"`): tinted, with `+` or `−` in the gutter,
   * while `code` holds no prefixes, so Copy copies it as it is. Ignored with `diff`.
   */
  readonly mark?: "add" | "remove";
  /** Tighter vertical padding. */
  readonly compact?: boolean;
  /**
   * Show only this many characters, with a note saying so. Default: 1,600 when `compact` without
   * `previewLines`, else no cap.
   */
  readonly maxChars?: number;
  /**
   * Show the first this many lines, with a button that grows the block to all of them in place.
   * The block then has no height cap and no vertical scroller of its own: for a host that is
   * already the scroller, such as a side panel.
   */
  readonly previewLines?: number;
  /** Soft-wrap long lines under a hanging indent instead of scrolling sideways. */
  readonly wrap?: boolean;
  /**
   * A 1-based line of `code` to tint and centre in the block's own scroller once it shows; it
   * scrolls again only when `markLine` changes, and nothing around the block scrolls. Absent, out
   * of range or not yet shown, nothing is marked.
   */
  readonly markLine?: number;
  /**
   * Fill the container's height and scroll there instead of at 432 px: for a pane that is all
   * code. The container needs a height. Ignored with `previewLines`.
   */
  readonly fill?: boolean;
  /** Host override for the highlighter; the default loads the catalog's own on first use. */
  readonly highlighter?: CodeHighlighterLoader;
  readonly class?: string;
};

/**
 * Source code with a copy button, an optional header, and optional line numbers or patch marks:
 * a 7 px round bordered frame on the card surface, a 36 px header with the file name in 13 px mono
 * and the label as a pill, a ghost `Copy` button whose copy and check icons cross-fade (opacity,
 * 3 px blur, scale 0.3, 220 ms ease-out), and the code in 13/20 px mono on the page color. The
 * header shows only with a `title` or `label`; without one Copy floats at the top right.
 */
const CodeBlock = (props: CodeBlockProps): JSX.Element => {
  let root: HTMLDivElement | undefined;
  let scroller: HTMLDivElement | undefined;
  const [highlighted, setHighlighted] = createSignal<Highlight>();
  const clipboard = createClipboardCopy();

  // A parent may re-derive equal props per update (a new object holding the same text). These memos
  // compare by value, so equal input rebuilds no rows, re-runs no highlight and leaves the DOM alone.
  const code = createMemo(() => props.code);
  const diff = createMemo(() => props.diff ?? false);
  const maxChars = createMemo(
    () =>
      props.maxChars ??
      (props.compact && props.previewLines === undefined ? COMPACT_MAX_CHARS : undefined),
  );
  const mark = createMemo(() => props.mark);
  const language = createMemo(() => codeLanguage(props.language ?? pathLanguage(props.path)));
  const loader = createMemo(() => props.highlighter ?? catalogHighlighter);
  const all = createMemo(() => codeRows(code(), diff(), maxChars(), mark()));
  const [grown, setGrown] = createSignal(false);
  const preview = createMemo(() => {
    const lines = props.previewLines;
    return lines !== undefined && all().rows.length > lines ? Math.max(1, lines) : undefined;
  });
  /** The rows shown: a preview's first lines until it grows, else all. Only these highlight. */
  const view = createMemo(() => {
    const lines = preview();
    const whole = all();
    return lines === undefined || grown() ? whole : { ...whole, rows: whole.rows.slice(0, lines) };
  });

  createEffect(
    () => ({ rows: view().rows, language: language(), loader: loader() }),
    ({ rows, language, loader }) => {
      if (language === "text" || root === undefined) return;
      const sources = highlightSources(rows);
      if (sources.length === 0) return;
      let live = true;
      void Promise.resolve(loader(root))
        .then((highlighter) =>
          highlighter === undefined
            ? undefined
            : Promise.all(
                sources.map((source) =>
                  highlighter.highlightCode(
                    source.map((row) => rows[row]!.text).join("\n"),
                    language,
                  ),
                ),
              ),
        )
        .then((htmls) => {
          if (live && htmls !== undefined) {
            setHighlighted({
              rows,
              language,
              result: placeHighlightedLines(rows.length, sources, htmls),
            });
          }
        })
        .catch(() => {});
      return () => {
        live = false;
      };
    },
  );

  // Until the current text's highlight lands, the last one stays on the rows it still describes, so
  // a changed text does not flash plain; another language shows plain.
  const shown = createMemo(() => {
    const last = highlighted();
    return last?.language === language() ? last : undefined;
  });
  /** Row `index`'s HTML from the shown highlight when its text, mark and side are unchanged. */
  const rowHtml = (row: CodeRow, index: number): string | undefined => {
    const last = shown();
    const was = last?.rows[index];
    return was !== undefined &&
      was.text === row.text &&
      was.mark === row.mark &&
      was.meta === row.meta
      ? last!.result.lines[index]
      : undefined;
  };

  const hasHeader = () => Boolean(props.title) || Boolean(props.label);
  const filled = () => props.fill === true && props.previewLines === undefined;
  const marked = () => props.diff === true || props.mark !== undefined;
  const numbered = () => props.lineNumbers === true && !marked();
  /** Per row: its patch sign, its 1-based number, or nothing; `undefined` when there is no gutter. */
  const gutterText = (row: CodeRow, index: number): string | undefined => {
    if (row.mark !== undefined) return MARK_SIGN[row.mark];
    if (numbered()) return String(index + 1);
    return marked() ? "" : undefined;
  };
  /** `markLine` while its row shows; appending rows below it leaves it unchanged. */
  const markedLine = createMemo(() => {
    const line = props.markLine;
    return line !== undefined && Number.isInteger(line) && line >= 1 && line <= view().rows.length
      ? line
      : undefined;
  });
  // Only the block's own scroller moves: `scrollIntoView` would scroll every ancestor too.
  createEffect(markedLine, (line) => {
    const row = line === undefined ? null : root?.querySelector("[data-line-marked]");
    if (row == null || scroller === undefined) return;
    const shown = scroller.getBoundingClientRect();
    const at = row.getBoundingClientRect();
    scroller.scrollTop += at.top - shown.top - (scroller.clientHeight - at.height) / 2;
  });
  const gutterWidth = () =>
    `max(2.5rem, calc(${numbered() ? String(view().rows.length).length : 1}ch + 1rem))`;

  const lines = (): JSX.Element => (
    <For each={view().rows} keyed={false}>
      {(row, index) => (
        <CodeLine
          row={row()}
          html={rowHtml(row(), index)}
          gutter={gutterText(row(), index)}
          gutterWidth={gutterWidth()}
          last={index === view().rows.length - 1}
          wrap={props.wrap === true}
          marked={markedLine() === index + 1}
        />
      )}
    </For>
  );

  const CopyButton = (): JSX.Element => (
    <CodeCopyButton copied={clipboard.copied()} onCopy={() => clipboard.copy(props.code)} />
  );

  return (
    <div
      ref={root}
      data-slot="code-block"
      data-fill={filled() ? "" : undefined}
      class={cn(
        "relative overflow-hidden rounded-[calc(var(--radius)-1px)] border bg-card data-[fill]:flex data-[fill]:h-full data-[fill]:min-h-0 data-[fill]:flex-col",
        props.class,
      )}
    >
      <Show
        when={hasHeader()}
        fallback={
          <div class="absolute end-[5px] top-[5px] z-10">
            <CopyButton />
          </div>
        }
      >
        <div class="flex min-h-[36px] items-center justify-between gap-2 border-b bg-card py-1 ps-[11px] pe-[5px]">
          <div class="flex min-w-0 items-baseline gap-1.5">
            <Show when={props.label}>
              {(label) => (
                <span class="shrink-0 rounded-full bg-border px-[5px] py-px text-xs font-medium leading-4 text-muted-foreground">
                  {label()}
                </span>
              )}
            </Show>
            <Show when={props.title}>
              {(title) => (
                <span
                  class="min-w-0 truncate font-mono text-xs font-medium leading-[18px] text-foreground"
                  title={title()}
                >
                  {title()}
                </span>
              )}
            </Show>
          </div>
          <CopyButton />
        </div>
      </Show>
      <div
        ref={scroller}
        tabindex={props.previewLines !== undefined && props.wrap ? undefined : "0"}
        class={cn(
          props.previewLines === undefined
            ? filled()
              ? "min-h-0 flex-1 overflow-auto bg-background pt-[9px] pb-[11px] font-mono text-xs leading-[20px] tabular-nums focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
              : "max-h-[432px] overflow-auto bg-background pt-[9px] pb-[11px] font-mono text-xs leading-[20px] tabular-nums focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
            : props.wrap
              ? "bg-background pt-[9px] pb-[11px] font-mono text-xs leading-[20px] tabular-nums focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
              : "overflow-x-auto bg-background pt-[9px] pb-[11px] font-mono text-xs leading-[20px] tabular-nums focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset",
          props.compact && "py-[7px]",
          !hasHeader() && "pe-20",
        )}
      >
        <pre
          class={
            props.wrap
              ? shown()
                ? "shiki w-full [tab-size:2]"
                : "w-full [tab-size:2]"
              : shown()
                ? "shiki w-max min-w-full"
                : "w-max min-w-full"
          }
          style={shown()?.result.pre}
        >
          <code>{lines()}</code>
        </pre>
      </div>
      <Show when={preview() !== undefined}>
        <button
          type="button"
          data-code-preview=""
          aria-expanded={grown() ? "true" : "false"}
          class="block w-full border-t px-3 py-2 text-start text-xs text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
          onClick={() => setGrown((was) => !was)}
        >
          {grown()
            ? "Show fewer lines"
            : `Show all ${all().rows.length.toLocaleString("en-US")} lines`}
        </button>
      </Show>
      <Show when={view().cut !== undefined}>
        <p class="border-t px-3 py-2 text-xs text-muted-foreground">
          Showing the first {view().cut!.toLocaleString("en-US")} characters
        </p>
      </Show>
    </div>
  );
};

export { CodeBlock };
export type { CodeBlockProps };
