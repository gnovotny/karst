// A running writer's arguments as they stream (`ActivityRow.stream`), in its opened row: each closed
// file as one line (`src/a.tsx · 212 lines`), the file streaming now as a header over a viewport
// about eight lines tall that follows its newest line, an `application_write`'s operations as
// sentences.
//
// Cost. A change of the stream only marks the view dirty; one animation frame reads the newest
// stream, colours the code lines completed since the last frame within `FRAME_BUDGET_MS`, one
// budget for every view drawing in the frame (the rest the next frame), and moves the viewport once. Lines have a fixed height, do not wrap and sit at
// their index; only the last `KEPT_LINES` and the open line are in the DOM. A line is coloured once
// (`colourLog`), from the grammar state the lines before it left, whichever view shows it; the
// line being typed stays plain until it ends. Diff lines (a replace, a patch update) take +/- tints
// only: a fragment tokenized from the initial state would colour wrong.

import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, For, onCleanup, Show, untrack } from "solid-js";

import type { RowStream } from "./activity-model";
import {
  usePanelHighlighter,
  type CodeHighlighter,
  type ColouredToken,
  type LineColourer,
  type LineState,
} from "./markdown";
import type { LineLog, StreamedSection } from "./streamed-args";

/** Lines the viewport shows at most. */
const VISIBLE_LINES = 8;

/** Lines kept in the DOM above the open line: the viewport's and as many above it. */
export const KEPT_LINES = 16;

/**
 * The time a frame spends colouring, across every view drawing in it; the lines left wait for the
 * next frame.
 */
const FRAME_BUDGET_MS = 4;

/** Lines coloured in one call of the colourer: small, so the budget is checked often. */
const BATCH_LINES = 8;

// ---------------------------------------------------------------------------------------------
// Colour
// ---------------------------------------------------------------------------------------------

/** How far a log's lines are coloured: kept per lines array, so every view shares it. */
export interface Colouring {
  readonly language: string;
  /** Lines coloured, from line 0. */
  coloured: number;
  /** The grammar state after line `coloured - 1`. */
  state: LineState | null;
  /** The tokens of the last `KEPT_LINES` lines coloured, by index. */
  readonly tokens: Map<number, readonly ColouredToken[]>;
}

/**
 * Colouring state by a log's lines array. A log's array is shared by its successive states and only
 * appended to, so lines once coloured never change; a fork's new array starts from line 0.
 */
const colourings = new WeakMap<readonly string[], Colouring>();

/**
 * The colouring time spent in one animation frame, by the frame's timestamp (the one every
 * `requestAnimationFrame` callback of a frame receives): every view drawing in the frame spends
 * from it, so a second view of a row draws from the shared colouring without colouring more.
 */
const spent = { frame: Number.NaN, ms: 0 };

/**
 * Colours `log`'s complete lines not yet coloured, a batch at a time from the saved state, while
 * frame `frame` has budget left (`FRAME_BUDGET_MS`, shared by every call in the frame); returns the
 * log's colouring. The first batch of a frame always runs, so colouring progresses.
 */
export function colourLog(
  log: LineLog,
  language: string,
  colourer: LineColourer,
  frame: number,
  now: () => number = () => performance.now(),
): Colouring {
  let colouring = colourings.get(log.lines);
  if (colouring === undefined || colouring.language !== language) {
    colouring = { language, coloured: 0, state: null, tokens: new Map() };
    colourings.set(log.lines, colouring);
  }
  if (spent.frame !== frame) {
    spent.frame = frame;
    spent.ms = 0;
  }
  while (colouring.coloured < log.count && spent.ms < FRAME_BUDGET_MS) {
    const start = now();
    const from = colouring.coloured;
    const end = Math.min(log.count, from + BATCH_LINES);
    const result = colourer(log.lines.slice(from, end), language, colouring.state);
    for (let index = Math.max(from, end - KEPT_LINES); index < end; index += 1)
      colouring.tokens.set(index, result.lines[index - from] ?? []);
    for (const index of colouring.tokens.keys())
      if (index < end - KEPT_LINES) colouring.tokens.delete(index);
    colouring.coloured = end;
    colouring.state = result.state;
    spent.ms += now() - start;
  }
  return colouring;
}

// ---------------------------------------------------------------------------------------------
// A frame
// ---------------------------------------------------------------------------------------------

/** How a line reads: code, a diff line by its mark, a hunk line, an operation's sentence. */
type Mark = "code" | "add" | "remove" | "context" | "hunk" | "prose";

interface FrameLine {
  readonly index: number;
  readonly mark: Mark;
  readonly text: string;
  /** Its colours once coloured; null while plain. */
  readonly tokens: readonly ColouredToken[] | null;
}

/** One file line: a closed file, or the streaming file's header. */
interface FileLine {
  readonly path: string;
  readonly note: string | null;
}

interface Frame {
  readonly closed: readonly FileLine[];
  readonly header: FileLine | null;
  /** The viewport's lines, the open one last. */
  readonly lines: readonly FrameLine[];
  /** All lines so far, the open one counted. */
  readonly total: number;
}

const EMPTY: Frame = { closed: [], header: null, lines: [], total: 0 };

const plural = (count: number, noun: string): string =>
  `${String(count)} ${noun}${count === 1 ? "" : "s"}`;

const VERBS: Readonly<Record<string, string>> = { add: "Add", update: "Update", delete: "Delete" };

/** `−3 +5`. */
const counts = (section: StreamedSection): string =>
  `−${String(section.removed)} +${String(section.added)}`;

/** What a file line notes after its path: its lines, its counts, or that it is deleted. */
function noteOf(section: StreamedSection): string | null {
  switch (section.kind) {
    case "write":
      return plural(section.lines, "line");
    case "add":
      return `+${String(section.lines)}`;
    case "replace":
    case "update":
      return counts(section);
    case "delete":
      return "deleted";
    default:
      return null;
  }
}

/** Each closed section's line, made once, so a frame keeps the lines above it in place. */
const closedLines = new WeakMap<StreamedSection, FileLine>();

function closedLine(section: StreamedSection): FileLine {
  let line = closedLines.get(section);
  if (line === undefined) {
    line = { path: section.path ?? "", note: noteOf(section) };
    closedLines.set(section, line);
  }
  return line;
}

/** The streaming file's header: a patch file line reads as its verb, a move joined to it. */
function headerLine(section: StreamedSection): FileLine {
  const path = section.path ?? "";
  const verb = section.kind === null ? undefined : VERBS[section.kind];
  const named =
    section.kind === "write" || section.kind === "replace" || verb === undefined
      ? path
      : `${verb} ${path}${section.moveTo === null ? "" : ` → ${section.moveTo}`}`;
  return { path: named, note: noteOf(section) };
}

/** A diff line by its first character. */
function diffLine(index: number, line: string): FrameLine {
  const first = line.charAt(0);
  return first === "+"
    ? { index, mark: "add", text: line.slice(1), tokens: null }
    : first === "-"
      ? { index, mark: "remove", text: line.slice(1), tokens: null }
      : first === "@"
        ? { index, mark: "hunk", text: line, tokens: null }
        : { index, mark: "context", text: line.slice(1), tokens: null };
}

/** How a frame colours code: the colourer and a path's language, once loaded. */
interface Colours {
  readonly colourer: LineColourer;
  readonly language: (path: string | undefined) => string | undefined;
}

/**
 * The frame for `stream` in animation frame `time`, colouring within its budget; `more` when lines
 * are left to colour, so another frame follows.
 */
function frameOf(
  stream: RowStream,
  colours: Colours | null,
  time: number,
): { readonly frame: Frame; readonly more: boolean } {
  if (stream.kind === "operations") {
    const from = Math.max(0, stream.lines.length - KEPT_LINES);
    return {
      frame: {
        closed: [],
        header: null,
        lines: stream.lines
          .slice(from)
          .map((text, offset) => ({ index: from + offset, mark: "prose", text, tokens: null })),
        total: stream.lines.length,
      },
      more: false,
    };
  }
  const closed = stream.sections.map(closedLine);
  const section = stream.open;
  if (section === null) return { frame: { ...EMPTY, closed }, more: false };
  // A file's header waits for its path: the next file opens before its path streams in.
  const header = section.path === null ? null : headerLine(section);
  const log = section.log;
  if (log === null || section.kind === "delete")
    return { frame: { ...EMPTY, closed, header }, more: false };
  const code = section.kind === "write" || section.kind === "add";
  const total = log.count + (log.open === "" ? 0 : 1);
  const from = Math.max(0, log.count - KEPT_LINES);
  const language =
    code && colours !== null ? colours.language(section.path ?? undefined) : undefined;
  const colouring =
    language === undefined || colours === null
      ? null
      : colourLog(log, language, colours.colourer, time);
  const lines: FrameLine[] = [];
  for (let index = from; index < log.count; index += 1) {
    const line = log.lines[index]!;
    lines.push(
      code
        ? { index, mark: "code", text: line, tokens: colouring?.tokens.get(index) ?? null }
        : diffLine(index, line),
    );
  }
  if (log.open !== "")
    lines.push(
      code
        ? { index: log.count, mark: "code", text: log.open, tokens: null }
        : diffLine(log.count, log.open),
    );
  return {
    frame: { closed, header, lines, total },
    more: colouring !== null && colouring.coloured < log.count,
  };
}

// ---------------------------------------------------------------------------------------------
// The view
// ---------------------------------------------------------------------------------------------

/** A line's classes by its mark; a diff line takes CodeBlock's row tints. */
const LINE_CLASS: Readonly<Record<Mark, string>> = {
  code: "writer-stream-line px-2",
  add: "writer-stream-line border-s-2 border-success-foreground bg-success px-2",
  remove: "writer-stream-line border-s-2 border-destructive bg-error/40 px-2",
  context: "writer-stream-line border-s-2 border-transparent px-2",
  hunk: "writer-stream-line border-s-2 border-transparent px-2 text-muted-foreground",
  prose: "writer-stream-line px-2 font-sans",
};

/** The gutter sign of a diff line. */
const SIGNS: Partial<Readonly<Record<Mark, string>>> = {
  add: "+",
  remove: "−",
  context: " ",
};

function StreamLine(props: { readonly line: FrameLine }): JSX.Element {
  return (
    <div
      data-writer-line={props.line.mark}
      class={LINE_CLASS[props.line.mark]}
      style={{ top: `calc(${String(props.line.index)} * var(--writer-line))` }}
    >
      <Show when={SIGNS[props.line.mark]}>
        {(sign) => (
          <span aria-hidden="true" class="mr-2 inline-block w-[1ch] select-none">
            {sign()}
          </span>
        )}
      </Show>
      <Show when={props.line.tokens} fallback={props.line.text}>
        {(tokens) => (
          <For each={tokens()}>{(token) => <span style={token.style}>{token.content}</span>}</For>
        )}
      </Show>
    </div>
  );
}

function FileLineView(props: { readonly line: FileLine; readonly kind: string }): JSX.Element {
  return (
    <p
      data-writer-file={props.kind}
      class="flex min-w-0 items-baseline gap-1.5 font-mono text-[11px] leading-5 text-muted-foreground"
    >
      <span class="min-w-0 truncate">{props.line.path}</span>
      <Show when={props.line.note}>
        {(note) => <span class="shrink-0 tabular-nums">· {note()}</span>}
      </Show>
    </p>
  );
}

/**
 * `stream` as it arrives, redrawn at most once per animation frame. The highlighter is the panel's
 * (`usePanelHighlighter`), loaded once a code line shows; without one, or before it loads, lines
 * show plain in the `.shiki` block and are coloured from line 0 once it has.
 */
export function WriterStream(props: { readonly stream: RowStream }): JSX.Element {
  const provided = usePanelHighlighter();
  const [frame, setFrame] = createSignal<Frame>(EMPTY, { ownedWrite: true });
  let element: HTMLElement | undefined;
  let colours: Colours | null = null;
  let loading = false;
  let pending: number | null = null;
  let disposed = false;
  const load = (): void => {
    if (loading || provided === undefined || element === undefined) return;
    loading = true;
    const host: Promise<CodeHighlighter> | undefined = provided(element);
    void host
      ?.then(async (highlighter) => {
        const colourer = await highlighter.lineColourer?.();
        if (colourer === undefined || highlighter.pathLanguage === undefined || disposed) return;
        colours = { colourer, language: highlighter.pathLanguage };
        schedule();
      })
      .catch(() => {});
  };
  const draw = (time: number): void => {
    pending = null;
    const stream = untrack(() => props.stream);
    if (stream.kind === "files" && (stream.open?.kind === "write" || stream.open?.kind === "add"))
      load();
    const next = frameOf(stream, colours, time);
    setFrame(next.frame);
    if (next.more) schedule();
  };
  const schedule = (): void => {
    if (pending === null && !disposed) pending = requestAnimationFrame(draw);
  };
  // A new stream only marks the view dirty.
  createEffect(
    () => props.stream,
    () => schedule(),
  );
  onCleanup(() => {
    disposed = true;
    if (pending !== null) cancelAnimationFrame(pending);
  });
  const shown = (): number => Math.min(frame().total, VISIBLE_LINES);
  const first = (): number => Math.max(0, frame().total - VISIBLE_LINES);
  return (
    <div
      data-writer-stream={props.stream.kind}
      class="mt-1 mb-1.5"
      ref={(node: HTMLElement) => {
        element = node;
      }}
    >
      <For each={frame().closed}>{(line) => <FileLineView line={line} kind="closed" />}</For>
      <Show when={frame().header}>{(header) => <FileLineView line={header()} kind="open" />}</Show>
      <Show when={frame().total > 0}>
        <div
          class="writer-stream shiki mt-0.5 rounded-md bg-muted font-mono text-[11px] text-foreground"
          data-scrolled={first() > 0 ? "" : undefined}
          style={{ height: `calc(${String(shown())} * var(--writer-line))` }}
        >
          <div
            class="writer-stream-scroll"
            style={{ transform: `translateY(calc(${String(-first())} * var(--writer-line)))` }}
          >
            <For each={frame().lines} keyed={(line: FrameLine) => line.index}>
              {(line) => <StreamLine line={line()} />}
            </For>
          </div>
        </div>
      </Show>
    </div>
  );
}
