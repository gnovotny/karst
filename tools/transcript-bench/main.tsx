// The transcript bench page: the real `Transcript` with `ActivityPanelContext` set, inside `[data-helm]` with Helm's generated
// UI stylesheet, 440 px wide. State comes from `reduceHelm` over Pi events. `page.mjs` builds
// this page for production; `run.mjs` drives `bench` in headless Chrome, and the browser lane's
// `packages/chat/test/transcript-window-browser.test.ts` runs `probe`, the layout cases jsdom
// cannot hold. `index.html` links the stylesheet.
import { render } from "@solidjs/web";
import { createMemo, createSignal, flush } from "solid-js";

import { turnActivity } from "../../packages/chat/src/activity-model";
import { createBottomFollower, type BottomFollower } from "../../packages/chat/src/follow-bottom";
import { initialHelmState, reduceHelm, type HelmState } from "../../packages/chat/src/state";
import { ActivityPanelContext, Transcript } from "../../packages/chat/src/transcript";
import {
  createTranscriptSearch,
  SEARCH_HIGHLIGHT_CLASS,
  TranscriptSearchContext,
  type TranscriptSearch,
} from "../../packages/chat/src/transcript-search";
import { TranscriptScrollContext } from "../../packages/chat/src/transcript-window";
import { createEdgeFades } from "../../packages/chat/src/scroll-fades";
import { ScrollToLatest } from "../../packages/chat/src/scroll-to-latest";

const usage = {
  input: 1,
  output: 1,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 2,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};
type PiEvent = Record<string, unknown>;
const pi = (event: PiEvent) => ({ kind: "pi", event }) as Parameters<typeof reduceHelm>[1];
let clock = 1793897938254;

/** The 1.4 KB answer of the trace: a heading, a list, a 20-line `ts` block and a table. */
export function answer(turn: number): string {
  return `## Change ${String(turn)}: the order form

I updated the **order form** so the total recalculates when a line changes${turn === 40 ? " (zanzibar)" : ""}. The handler now reads the
quantity and price from the row, and the summary card shows the new subtotal, tax and total.

- \`src/routes/orders.tsx\`: the form keeps one signal per line.
- \`src/server/orders.ts\`: \`saveOrder\` validates the lines before writing.
- The table sorts by date, newest first.

\`\`\`ts
export function lineTotal(line: { quantity: number; price: number }): number {
  const quantity = Math.max(0, Math.floor(line.quantity));
  const price = Math.round(line.price * 100) / 100;
  return quantity * price;
}

export function orderTotal(lines: readonly { quantity: number; price: number }[]): number {
  let total = 0;
  for (const line of lines) total += lineTotal(line);
  return Math.round(total * 100) / 100;
}

export const TAX_RATE = 0.2;
export function withTax(total: number): number {
  return Math.round(total * (1 + TAX_RATE) * 100) / 100;
}
\`\`\`

| Field | Before | After |
|---|---|---|
| Subtotal | stale | recalculated |
| Tax | missing | 20% |
| Total | stale | recalculated |

Open the Orders page and change a quantity to check it. If the total looks wrong, tell me which line.
`;
}

/** One turn: the prompt, a `source_read` with its result, then the answer (streamed or whole). */
function turnEvents(turn: number, streamAnswer: boolean): PiEvent[] {
  const id = `call_${String(turn)}|fc_${String(turn)}`;
  const args = { target: { kind: "project" }, selections: [{ path: "src/routes/orders.tsx" }] };
  // A `source_read` result as the Karst Pi extension hands it over, so the row decodes and folds.
  const hex = "0".repeat(32);
  const basis = {
    kind: "project",
    snapshot: {
      revision: 3,
      accepted: { acceptedRevisionId: `apr2_b3:${hex}`, acceptedRecordId: `aprr3_b3:${hex}` },
      head: { sessionId: "session", walEpoch: "epoch", seq: 7, projectId: `npr2_b3:${hex}` },
      derivationContextId: `dc1_b3:${hex}`,
    },
  };
  const structured = {
    revision: 1,
    outcome: "read",
    target: { kind: "project" },
    basis,
    draftBasis: basis,
    draft: { generation: 1, dirty: false, invalidated: false },
    diagnostics: [],
    nextCursor: null,
    rows: [
      {
        path: "src/routes/orders.tsx",
        contentHash: "h",
        startLine: 1,
        lineCount: 40,
        totalLines: 40,
        continues: false,
        text: "import x from 'y';",
      },
    ],
  };
  const readContent = [{ type: "text", text: JSON.stringify(structured) }];
  const readDetails = {
    mcpTool: "source_read",
    result: { content: readContent, structuredContent: structured },
  };
  const assistant = (content: unknown[], stopReason: string) => ({
    role: "assistant",
    content,
    provider: "f",
    model: "f",
    usage,
    stopReason,
    timestamp: (clock += 10),
  });
  const events: PiEvent[] = [
    { type: "agent_start" },
    {
      type: "message_end",
      message: {
        role: "user",
        content: [
          {
            type: "text",
            text: `Turn ${String(turn)}: make the order total update when a line changes, and show tax.`,
          },
        ],
        timestamp: (clock += 1000),
      },
    },
    { type: "message_start", message: assistant([], "pending") },
    {
      type: "message_end",
      message: assistant(
        [{ type: "toolCall", id, name: "source_read", arguments: args }],
        "toolUse",
      ),
    },
    { type: "tool_execution_start", toolCallId: id, toolName: "source_read", args },
    {
      type: "tool_execution_end",
      toolCallId: id,
      toolName: "source_read",
      result: { content: readContent, details: readDetails },
      isError: false,
    },
    {
      type: "message_end",
      message: {
        role: "toolResult",
        toolCallId: id,
        toolName: "source_read",
        content: readContent,
        details: readDetails,
        isError: false,
        timestamp: (clock += 10),
      },
    },
    { type: "message_start", message: assistant([], "pending") },
  ];
  if (streamAnswer) return events;
  events.push({
    type: "message_end",
    message: assistant([{ type: "text", text: answer(turn) }], "stop"),
  });
  events.push({ type: "agent_settled", aborted: false });
  return events;
}

function build(turns: number): HelmState {
  let state = initialHelmState;
  for (let turn = 0; turn < turns; turn += 1)
    for (const event of turnEvents(turn, false)) state = reduceHelm(state, pi(event));
  return state;
}

const [state, setState] = createSignal<HelmState>(initialHelmState);
const panel = { sidebar: false, available: () => true, shown: () => null, view() {}, release() {} };
const host = document.getElementById("panel")!;
let log!: HTMLDivElement;
let content!: HTMLDivElement;
let search!: TranscriptSearch;

const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
/** Resolves in the task right after the next frame's paint. */
const painted = () =>
  new Promise((resolve) =>
    requestAnimationFrame(() => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => resolve(null);
      channel.port2.postMessage(0);
    }),
  );
/** Waits until the element count holds for 3 frames and no Markdown block is still pending. */
async function idle(): Promise<void> {
  let last = -1;
  let stable = 0;
  for (let index = 0; index < 2000; index += 1) {
    await frame();
    const count = document.getElementsByTagName("*").length;
    const pending = content.querySelector('[data-markdown-state="pending"]') !== null;
    if (!pending && count === last) {
      stable += 1;
      if (stable >= 3) return;
    } else stable = 0;
    last = count;
  }
  throw new Error("the transcript did not settle in 2000 frames");
}
function stat(values: readonly number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
  return {
    n: sorted.length,
    median: +at(0.5).toFixed(3),
    p95: +at(0.95).toFixed(3),
    max: +sorted.at(-1)!.toFixed(3),
    sum: +values.reduce((a, b) => a + b, 0).toFixed(1),
  };
}

let follower!: BottomFollower;

/**
 * Helm's log: the follower owns the scroller and the transcript windows its rows in it, with
 * Helm's search. `full`: no scroll context, so every row mounts (the transcript before the window).
 */
function renderLog(
  options: {
    readonly full?: boolean;
    readonly emptyText?: string;
    readonly pill?: boolean;
    /** The state the transcript shows, pending while it returns a promise. */
    readonly hold?: () => Promise<HelmState> | HelmState;
  } = {},
): void {
  render(() => {
    const shown = createMemo(() => options.hold?.() ?? state());
    follower = createBottomFollower();
    search = createTranscriptSearch();
    const fades = createEdgeFades();
    const transcript = () => (
      <ActivityPanelContext value={panel}>
        <TranscriptSearchContext value={search}>
          <Transcript
            messages={shown().messages}
            running={shown().connection === "running"}
            classifierTurn={shown().classifierTurn}
            openQuestions={shown().openQuestions}
            empty={options.emptyText === undefined ? undefined : () => <p>{options.emptyText}</p>}
          />
        </TranscriptSearchContext>
      </ActivityPanelContext>
    );
    const scroller = (
      <div
        ref={(element: HTMLDivElement) => {
          log = element;
          follower.ref(element);
          if (options.pill === true) fades.ref(element);
        }}
        class={`chat-messages-scroll relative flex min-h-0 flex-1 flex-col overflow-y-auto px-3 py-2 [scrollbar-gutter:stable] ${SEARCH_HIGHLIGHT_CLASS}`}
      >
        <div
          ref={(element: HTMLDivElement) => {
            content = element;
            follower.content(element);
            if (options.pill === true) fades.watch(element);
          }}
          class="flex flex-1 flex-col gap-3"
        >
          {options.full === true ? (
            transcript()
          ) : (
            <TranscriptScrollContext value={follower}>{transcript()}</TranscriptScrollContext>
          )}
        </div>
      </div>
    );
    // As Helm's log: the scroll-to-latest pill sits over it, in a relative box.
    return options.pill === true ? (
      <div class="relative flex min-h-0 flex-1 flex-col">
        {scroller}
        <ScrollToLatest
          follower={follower}
          below={fades.bottom}
          turns={() => state().messages.filter((message) => message.role === "user").length}
        />
      </div>
    ) : (
      scroller
    );
  }, host);
}

const bench = {
  /** `full`: no scroll context, so every row mounts (the transcript before the window). */
  async mount(turns: number, full = false) {
    const built = build(turns);
    const start = performance.now();
    setState(built);
    renderLog({ full });
    flush();
    const sync = performance.now() - start;
    void log.scrollHeight;
    const firstLayout = performance.now() - start;
    await idle();
    const settled = performance.now() - start;
    return {
      turns,
      messages: built.messages.length,
      syncMs: +sync.toFixed(1),
      firstLayoutMs: +firstLayout.toFixed(1),
      settledMs: +settled.toFixed(1),
      elements: document.getElementsByTagName("*").length,
      mountedTurns: content.querySelectorAll("[data-activity-turn]").length,
      scrollHeight: log.scrollHeight,
      // Reload starts at the bottom: the follower put it there, nothing here scrolled.
      fromBottom: Math.round(log.scrollHeight - log.scrollTop - log.clientHeight),
    };
  },
  /**
   * Scrolls from the bottom to the top and back in steps of half the view. After each step's first
   * painted frame, the visible rows' places are read, then again three frames later: a row that
   * moved in between jumped under the reader after its measure.
   */
  async scroll() {
    const places = (): Map<string, number> => {
      const view = log.getBoundingClientRect();
      const out = new Map<string, number>();
      for (const row of content.querySelectorAll<HTMLElement>("[data-activity-turn]")) {
        const box = row.getBoundingClientRect();
        if (box.bottom > view.top && box.top < view.bottom)
          out.set(row.dataset.activityTurn!, box.top - view.top);
      }
      return out;
    };
    const step = Math.round(log.clientHeight / 2);
    let moved = 0;
    let steps = 0;
    let mountedMax = 0;
    const visit = async (target: number): Promise<void> => {
      log.scrollTop = target;
      // Read what a frame painted: a rAF callback runs before that frame's layout and
      // ResizeObserver callbacks, the task after it runs after its paint.
      await painted();
      const first = places();
      await painted();
      await painted();
      await painted();
      for (const [key, top] of places()) {
        const before = first.get(key);
        if (before !== undefined) moved = Math.max(moved, Math.abs(top - before));
      }
      mountedMax = Math.max(mountedMax, content.querySelectorAll("[data-activity-turn]").length);
      steps += 1;
    };
    while (log.scrollTop > 0) await visit(Math.max(0, log.scrollTop - step));
    const atTop = log.scrollTop;
    while (log.scrollHeight - log.scrollTop - log.clientHeight > 1)
      await visit(log.scrollTop + step);
    await idle();
    return {
      steps,
      maxMovePx: +moved.toFixed(2),
      mountedTurnsMax: mountedMax,
      atTop,
      fromBottom: Math.round(log.scrollHeight - log.scrollTop - log.clientHeight),
      scrollHeight: log.scrollHeight,
    };
  },
  /** Streams turn `turn`'s answer in 6-character deltas, timing each from `setState` to after `flush()`. */
  async stream(turn: number, chunk = 6) {
    let current = state();
    for (const event of turnEvents(turn, true)) current = reduceHelm(current, pi(event));
    setState(current);
    flush();
    await idle();
    current = reduceHelm(
      current,
      pi({
        type: "message_update",
        usage,
        assistantMessageEvent: { type: "text_start", contentIndex: 0 },
      }),
    );
    setState(current);
    flush();
    await idle();
    const text = answer(turn);
    const render: number[] = [];
    const layout: number[] = [];
    const model: number[] = [];
    for (let at = 0; at < text.length; at += chunk) {
      current = reduceHelm(
        current,
        pi({
          type: "message_update",
          usage,
          assistantMessageEvent: {
            type: "text_delta",
            contentIndex: 0,
            delta: text.slice(at, at + chunk),
          },
        }),
      );
      const t1 = performance.now();
      setState(current);
      flush();
      const t2 = performance.now();
      // The follower's `toBottom`: reads layout.
      log.scrollTop = log.scrollHeight;
      layout.push(performance.now() - t2);
      render.push(t2 - t1);
      await new Promise((resolve) => setTimeout(resolve, 0));
      const m0 = performance.now();
      turnActivity({
        messages: current.messages,
        openQuestions: [],
        classifierWaiting: null,
        classifierTurn: null,
        running: true,
      });
      model.push(performance.now() - m0);
    }
    // The paced text catches up before the scroll walk, so a growing answer is not read as a jump.
    const streamed = () =>
      [...log.querySelectorAll("[data-activity-turn]")].at(-1)?.textContent ?? "";
    const deadline = performance.now() + 5_000;
    while (!streamed().includes("tell me which line.") && performance.now() < deadline)
      await frame();
    return {
      turn,
      deltas: render.length,
      renderJsMs: stat(render),
      layoutMs: stat(layout),
      turnActivityMs: stat(model),
      elements: document.getElementsByTagName("*").length,
    };
  },

  /**
   * From the bottom, searches for `query` and goes to its first hit (stage 5): times the model's
   * count, then the reveal until the hit is marked (`CSS.highlights`), and checks that the marked
   * text is the query, inside turn `turn`'s row, and in the log's view.
   */
  async search(query: string, turn: number) {
    const fromBottomBefore = Math.round(log.scrollHeight - log.scrollTop - log.clientHeight);
    const mountedTurnsBefore = content.querySelectorAll("[data-activity-turn]").length;
    const wanted = state().messages.filter((message) => message.role === "user")[turn]!.key;
    const mountedBefore = content.querySelector(`[data-activity-turn="${wanted}"]`) !== null;
    const start = performance.now();
    search.show();
    search.setQuery(query);
    flush();
    const total = search.total();
    const countedMs = performance.now() - start;
    const go = performance.now();
    search.next();
    flush();
    const current = (): Range | undefined =>
      [...(CSS.highlights.get("karst-transcript-search-current") ?? [])][0] as Range | undefined;
    const deadline = go + 5_000;
    while (current() === undefined && performance.now() < deadline) await frame();
    const markedMs = performance.now() - go;
    await idle();
    const range = current();
    const hit = range?.startContainer.parentElement ?? null;
    const box = range?.getBoundingClientRect();
    const view = log.getBoundingClientRect();
    const result = {
      query,
      total,
      countedMs: +countedMs.toFixed(1),
      markedMs: Math.round(markedMs),
      fromBottomBefore,
      mountedBefore,
      mountedTurnsBefore,
      text: range?.toString() ?? null,
      inTurn: hit?.closest<HTMLElement>("[data-activity-turn]")?.dataset.activityTurn === wanted,
      inView: box !== undefined && box.top >= view.top && box.bottom <= view.bottom,
      hitTop: box === undefined ? null : Math.round(box.top - view.top),
      hitHeight: box === undefined ? null : Math.round(box.height),
      viewHeight: Math.round(view.height),
      color:
        hit === null
          ? null
          : getComputedStyle(hit, "::highlight(karst-transcript-search-current)").backgroundColor,
      mountedTurnsAfter: content.querySelectorAll("[data-activity-turn]").length,
    };
    search.close();
    flush();
    return result;
  },
  /**
   * Streams one more turn's answer in real time, a delta of `chunk` characters every `everyMs`,
   * then ends it. Counts the Markdown renders while it streams (MutationObserver batches that
   * write a block's source, one per render) and times the end from `message_end` to the
   * answer's last words in the DOM.
   */
  async pace(turn: number, everyMs = 8, chunk = 6) {
    let current = state();
    const send = (event: Record<string, unknown>): void => {
      current = reduceHelm(current, pi(event));
      setState(current);
      flush();
    };
    for (const event of turnEvents(turn, true)) current = reduceHelm(current, pi(event));
    setState(current);
    flush();
    await idle();
    send({
      type: "message_update",
      usage,
      assistantMessageEvent: { type: "text_start", contentIndex: 0 },
    });
    await idle();
    const rows = log.querySelectorAll("[data-activity-turn]");
    const row = rows[rows.length - 1]!;
    // A Markdown render writes each changed block's source (`data-markdown-raw`) or inserts the
    // block; the highlighted HTML that follows a pending block is the same render's second
    // write, not counted.
    let renders = 0;
    const rendered = (record: MutationRecord): boolean =>
      (record.type === "attributes" && record.attributeName === "data-markdown-raw") ||
      (record.type === "childList" &&
        [...record.addedNodes].some(
          (node) => node instanceof HTMLElement && node.dataset.markdownBlock !== undefined,
        ));
    const observer = new MutationObserver((records) => {
      if (records.some(rendered)) renders += 1;
    });
    observer.observe(row, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    });
    const text = answer(turn);
    const start = performance.now();
    let deltas = 0;
    for (let at = 0; at < text.length; at += chunk) {
      send({
        type: "message_update",
        usage,
        assistantMessageEvent: {
          type: "text_delta",
          contentIndex: 0,
          delta: text.slice(at, at + chunk),
        },
      });
      deltas += 1;
      await new Promise((resolve) => setTimeout(resolve, everyMs));
    }
    const streamedMs = performance.now() - start;
    const rendersWhileStreaming = renders;
    const ended = performance.now();
    send({
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: "text", text }],
        provider: "f",
        model: "f",
        usage,
        stopReason: "stop",
        timestamp: (clock += 10),
      },
    });
    send({ type: "agent_settled", aborted: false });
    const last = "tell me which line.";
    const deadline = ended + 5_000;
    while (!(row.textContent ?? "").includes(last) && performance.now() < deadline) await frame();
    const wholeMs = performance.now() - ended;
    observer.disconnect();
    return {
      turn,
      deltas,
      everyMs,
      streamedMs: Math.round(streamedMs),
      renders: rendersWhileStreaming,
      rendersPerSecond: Math.round((rendersWhileStreaming / streamedMs) * 1000 * 10) / 10,
      wholeAfterEndMs: Math.round(wholeMs),
      whole: (row.textContent ?? "").includes(last),
    };
  },
};

/** One short turn: a prompt and a one-line answer. */
function buildShort(turns: number): HelmState {
  let state = initialHelmState;
  for (let turn = 0; turn < turns; turn += 1) {
    const reply = (content: unknown[], stopReason: string) =>
      pi({
        type: "message_end",
        message: {
          role: "assistant",
          content,
          provider: "f",
          model: "f",
          usage,
          stopReason,
          timestamp: (clock += 10),
        },
      });
    for (const event of [
      pi({ type: "agent_start" }),
      pi({
        type: "message_end",
        message: {
          role: "user",
          content: [{ type: "text", text: `Question ${String(turn)}` }],
          timestamp: (clock += 1000),
        },
      }),
      reply([{ type: "text", text: `Done ${String(turn)}.` }], "stop"),
      pi({ type: "agent_settled", aborted: false }),
    ])
      state = reduceHelm(state, event);
  }
  return state;
}

/** Where `element` is in the log's view: px from the view's top. */
const place = (element: Element): number =>
  Math.round(element.getBoundingClientRect().top - log.getBoundingClientRect().top);
const mountedRows = (): HTMLElement[] => [
  ...content.querySelectorAll<HTMLElement>("[data-activity-turn]"),
];
/** A 500 px block at the end of `row`, as a highlighted code block or an expanding turn adds. */
function grow(row: HTMLElement): void {
  const block = document.createElement("div");
  block.style.height = "500px";
  row.append(block);
}
/** Opens a 30-turn chat at the bottom, then scrolls up `by` px, so the log no longer follows. */
async function openAndScrollUp(by: number): Promise<Set<HTMLElement>> {
  setState(build(30));
  renderLog();
  flush();
  await idle();
  const firstRender = new Set(mountedRows());
  log.scrollTop -= by;
  await idle();
  return firstRender;
}

/**
 * Frames from now until `element` sits at its bottom: the time of the first frame there, and how
 * many frames on the way showed a new place.
 */
async function settleAtBottom(
  element: HTMLElement,
  start: number,
): Promise<{ readonly ms: number; readonly steps: number }> {
  let steps = 0;
  let last = element.scrollTop;
  for (let frames = 0; frames < 600; frames += 1) {
    await frame();
    if (element.scrollTop !== last) steps += 1;
    last = element.scrollTop;
    if (element.scrollHeight - element.scrollTop - element.clientHeight <= 1)
      return { ms: Math.round(performance.now() - start), steps };
  }
  return { ms: -1, steps };
}

/** One frame as painted: the rows in view, the log's scroll, and what scripts scrolled since the last. */
interface MotionFrame {
  /** `performance.now()` after the frame's paint, ms. */
  readonly at: number;
  readonly following: boolean;
  readonly scrollTop: number;
  /** The end's distance below the view, px. */
  readonly gap: number;
  /** The log's scroll height, px. */
  readonly height: number;
  /** Scroll moved by script while the log did not follow (the window keeping the view), px. */
  readonly kept: number;
  /** Scroll moved by script while the log followed (the follower going to the end), px. */
  readonly followed: number;
  /** Each row in view: its key and its top in the log's view, px. */
  readonly rows: readonly (readonly [string, number])[];
}
/** A `layout-shift` entry: when, and how far each moved node moved, px. */
interface MotionShift {
  readonly at: number;
  readonly moves: readonly number[];
}
let motion:
  | {
      readonly frames: MotionFrame[];
      readonly shifts: MotionShift[];
      readonly wheel: { count: number; trusted: boolean };
      readonly stop: () => void;
    }
  | undefined;

/**
 * Records what each frame paints (after openclaw `ui/src/e2e/chat-motion.e2e.test.ts` and
 * `chat-transcript-end-follow.browser.test.ts`, MIT; the method, not the code): in a
 * ResizeObserver callback each frame, after layout and before paint, the rows in view, the log's
 * scroll and the end's gap; each scroll a script made since, split by whether the log followed;
 * and Chrome's `layout-shift` entries.
 */
function recordMotion(): void {
  let kept = 0;
  let followed = 0;
  const frames: MotionFrame[] = [];
  const shifts: MotionShift[] = [];
  const wheel = { count: 0, trusted: false };
  const scripted = <T,>(write: () => T): T => {
    const following = follower.following();
    const before = log.scrollTop;
    const result = write();
    if (following) followed += log.scrollTop - before;
    else kept += log.scrollTop - before;
    return result;
  };
  const scrollTop = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
  const { scrollTo, scrollBy } = Element.prototype;
  Object.defineProperty(log, "scrollTop", {
    configurable: true,
    get: () => scrollTop.get!.call(log) as number,
    set: (value: number) => {
      scripted(() => scrollTop.set!.call(log, value));
    },
  });
  log.scrollTo = ((...args: unknown[]) =>
    scripted(() => scrollTo.apply(log, args as never))) as Element["scrollTo"];
  log.scrollBy = ((...args: unknown[]) =>
    scripted(() => scrollBy.apply(log, args as never))) as Element["scrollBy"];
  type Shift = PerformanceEntry & {
    readonly sources?: readonly {
      readonly previousRect: DOMRectReadOnly;
      readonly currentRect: DOMRectReadOnly;
    }[];
  };
  // A source's rects are its box clipped to what the log shows, and empty outside it: a node that
  // crosses the view's edge moves by an edge both rects hold unclipped, or by none that can be read.
  const moveOf = ({
    previousRect: was,
    currentRect: now,
  }: NonNullable<Shift["sources"]>[number]) => {
    const view = log.getBoundingClientRect();
    const top = Math.max(0, view.top) + 0.5;
    const bottom = Math.min(window.innerHeight, view.bottom) - 0.5;
    if (was.height === 0 || now.height === 0) return 0;
    if (was.top > top && now.top > top) return Math.round(now.top - was.top);
    if (was.bottom < bottom && now.bottom < bottom) return Math.round(now.bottom - was.bottom);
    return 0;
  };
  const onShifts = (entries: PerformanceEntryList): void => {
    for (const entry of entries as Shift[])
      shifts.push({
        at: entry.startTime,
        moves: (entry.sources ?? []).map(moveOf).filter((move) => move !== 0),
      });
  };
  const shiftObserver = new PerformanceObserver((list) => onShifts(list.getEntries()));
  shiftObserver.observe({ type: "layout-shift" });
  const sample = (): MotionFrame => {
    const view = log.getBoundingClientRect();
    const rows: [string, number][] = [];
    for (const row of mountedRows()) {
      const box = row.getBoundingClientRect();
      if (box.bottom > view.top && box.top < view.bottom)
        rows.push([row.dataset.activityTurn!, box.top - view.top]);
    }
    const frame = {
      at: performance.now(),
      following: follower.following(),
      scrollTop: log.scrollTop,
      gap: log.scrollHeight - log.clientHeight - log.scrollTop,
      height: log.scrollHeight,
      kept,
      followed,
      rows,
    };
    kept = 0;
    followed = 0;
    return frame;
  };
  // Each frame is read in a ResizeObserver callback, after layout and before paint: this observer
  // is the last one made, so it runs after the window's and the follower's corrections. A sample
  // after the paint could see a task's change the frame did not paint. A ticker that changes
  // width every frame makes it call back every frame.
  const ticker = document.body.appendChild(document.createElement("div"));
  ticker.style.cssText = "position:fixed;left:0;top:0;height:0;width:1px;pointer-events:none";
  const sampler = new ResizeObserver(() => frames.push(sample()));
  sampler.observe(ticker);
  let recording = true;
  const tick = (): void => {
    if (!recording) return;
    ticker.style.width = ticker.style.width === "1px" ? "2px" : "1px";
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  const onWheel = (event: WheelEvent): void => {
    wheel.count += 1;
    wheel.trusted = event.isTrusted;
  };
  log.addEventListener("wheel", onWheel, { capture: true, passive: true });
  motion = {
    frames,
    shifts,
    wheel,
    stop: () => {
      recording = false;
      onShifts(shiftObserver.takeRecords());
      shiftObserver.disconnect();
      sampler.disconnect();
      ticker.remove();
      log.removeEventListener("wheel", onWheel, { capture: true });
      for (const name of ["scrollTop", "scrollTo", "scrollBy"])
        delete (log as unknown as Record<string, unknown>)[name];
    },
  };
}

/**
 * Ends the recording and reads it.
 *
 * - `jumps`: between two painted frames in which the log did not follow, how far a row in view
 *   moved in the scroll content beyond what the window's own scrolls made up for: zero when only
 *   the reader's scroll moved it. While following, the end is the reference instead: `gaps` lists
 *   the gap of 1 px or more in each frame that paints the content at a new height. (A reader who
 *   scrolls within 80 px of the end follows from there, and goes to the end when content grows.)
 * - `shifts`: Chrome's `layout-shift` entries, each with the scroll a script made before that
 *   frame's paint (`corrected`). Chrome records a shift at the layout before ResizeObserver
 *   callbacks run, so a move the window or the follower makes up for in its callback, before
 *   paint, is still an entry; `unexplained` lists the entries in which some node moved by other
 *   than that correction.
 */
function motionResult() {
  const recorded = motion!;
  recorded.stop();
  const { frames } = recorded;
  const jumps: { at: number; px: number; row: string }[] = [];
  for (let index = 1; index < frames.length; index += 1) {
    const [before, after] = [frames[index - 1]!, frames[index]!];
    if (before.following || after.following) continue;
    const was = new Map(before.rows);
    for (const [key, top] of after.rows) {
      const old = was.get(key);
      if (old === undefined) continue;
      const px = Math.round(top - old + after.scrollTop - before.scrollTop - after.kept);
      if (px !== 0) jumps.push({ at: Math.round(after.at), px, row: key });
    }
  }
  const shifts = recorded.shifts.map((shift) => {
    const frame = frames.find((candidate) => candidate.at >= shift.at);
    const corrected = frame === undefined ? 0 : Math.round(frame.kept + frame.followed);
    return { at: Math.round(shift.at), moves: shift.moves, corrected };
  });
  return {
    frames: frames.length,
    wheels: recorded.wheel.count,
    trusted: recorded.wheel.trusted,
    followedFrames: frames.filter((frame) => frame.following).length,
    jumps,
    gaps: frames
      .filter(
        (frame, index) =>
          index > 0 &&
          frame.following &&
          frame.height !== frames[index - 1]!.height &&
          Math.abs(frame.gap) >= 1,
      )
      .map((frame) => Math.round(frame.gap)),
    shifts,
    unexplained: shifts.filter(
      (shift) =>
        shift.corrected === 0 || shift.moves.some((move) => Math.abs(move - shift.corrected) > 1),
    ),
  };
}

/** Streams turn `turn`'s answer, `chunk` characters every frame, round and round until stopped. */
function streamTurn(turn: number, chunk = 6): () => void {
  let current = state();
  for (const event of turnEvents(turn, true)) current = reduceHelm(current, pi(event));
  current = reduceHelm(
    current,
    pi({
      type: "message_update",
      usage,
      assistantMessageEvent: { type: "text_start", contentIndex: 0 },
    }),
  );
  setState(current);
  flush();
  const text = answer(turn);
  let at = 0;
  let stopped = false;
  const tick = (): void => {
    if (stopped) return;
    const from = at % text.length;
    current = reduceHelm(
      current,
      pi({
        type: "message_update",
        usage,
        assistantMessageEvent: {
          type: "text_delta",
          contentIndex: 0,
          delta: text.slice(from, from + chunk),
        },
      }),
    );
    at += chunk;
    setState(current);
    flush();
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return () => (stopped = true);
}
let stopStream: (() => void) | undefined;

/** Where the test's wheel goes: the middle of the log, in page coordinates. */
function logMiddle(): { readonly x: number; readonly y: number } {
  const box = log.getBoundingClientRect();
  return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
}

/** The motion cases; the test drives a real wheel between `start` and `motion`. */
const motionProbe = {
  /**
   * A chat of `turns` turns at its bottom; with `streaming`, one more turn streams in at the end,
   * a delta a frame, and every row has been in view once (measured) before the recording starts.
   * Starts recording; returns where to point the wheel.
   */
  async start(turns: number, streaming = false) {
    await bench.mount(turns);
    if (streaming) {
      while (log.scrollTop > 0) {
        log.scrollTop = Math.max(0, log.scrollTop - log.clientHeight);
        await frame();
        await frame();
      }
      await idle();
      log.scrollTop = log.scrollHeight;
      await idle();
      stopStream = streamTurn(turns);
      for (let at = 0; at < 30; at += 1) await frame();
    }
    recordMotion();
    return logMiddle();
  },
  /** Whether the log follows, and its scroll position: the test's wheel loop reads it. */
  where: () => ({ following: follower.following(), scrollTop: log.scrollTop }),
  /** Once the log's scroll position held for 5 frames (a wheel's animation ended): the time, ms. */
  async still() {
    const deadline = performance.now() + 3_000;
    for (let held = 0, last = log.scrollTop; held < 5 && performance.now() < deadline;) {
      await frame();
      held = log.scrollTop === last ? held + 1 : 0;
      last = log.scrollTop;
    }
    return performance.now();
  },
  /** Stops the streaming `start` began, then the recording: what it saw (`motionResult`). */
  async motion() {
    stopStream?.();
    await painted();
    return motionResult();
  },
  /**
   * A chat of `turns` turns, followed at its bottom while one more turn streams for 120 frames,
   * then while a row wholly above the view grows 500 px.
   */
  async follow(turns: number) {
    await bench.mount(turns);
    recordMotion();
    const stop = streamTurn(turns);
    for (let at = 0; at < 120; at += 1) await frame();
    stop();
    for (let at = 0; at < 10; at += 1) await frame();
    const top = log.getBoundingClientRect().top;
    grow(
      mountedRows()
        .filter((row) => row.getBoundingClientRect().bottom < top)
        .at(-1)!,
    );
    for (let at = 0; at < 10; at += 1) await frame();
    await painted();
    return motionResult();
  },
};

/** Layout cases for `packages/chat/test/transcript-window-browser.test.ts`; one per fresh page. */
const probe = {
  /**
   * 40 px above the bottom of a 30-turn chat the reader opens something (the log stops
   * following), then a row above the view grows 500 px: whether the log follows again, and how
   * far the last row moved.
   */
  async openedAtBottom() {
    setState(build(30));
    renderLog();
    flush();
    await idle();
    log.scrollTop -= 40;
    await idle();
    follower.release();
    await frame();
    const top = log.getBoundingClientRect().top;
    const above = mountedRows().find((row) => row.getBoundingClientRect().bottom < top)!;
    const last = mountedRows().at(-1)!;
    const before = place(last);
    grow(above);
    await idle();
    return { following: follower.following(), moved: place(last) - before };
  },
  /** The bench's scroll stage over `turns` turns: how far a row in view moved after its step. */
  async scrollMoves(turns: number) {
    await bench.mount(turns);
    return (await bench.scroll()).maxMovePx;
  },
  /**
   * Search goes from the bottom of `turns` turns to turn 20's heading: how far the hit's middle
   * ends from the view's, once the rows around it rendered.
   */
  async searchCentred(turns: number) {
    await bench.mount(turns);
    const found = await bench.search("Change 20:", 20);
    return found.hitTop === null || found.hitHeight === null
      ? null
      : Math.round(found.hitTop + found.hitHeight / 2 - found.viewHeight / 2);
  },
  /**
   * The pill's jump from `distance` px above the bottom of a 30-turn chat: the arrow's box and
   * the time until the log is at its bottom. `native` is the same scroll on a plain element (a smooth
   * `scrollTo` to the bottom), for the same distance.
   */
  async jump(distance: number) {
    setState(build(30));
    renderLog({ pill: true });
    flush();
    await idle();
    log.scrollTop -= distance;
    await idle();
    const pill = document.querySelector<HTMLElement>("[data-scroll-to-latest]")!;
    const box = pill.getBoundingClientRect();
    const start = performance.now();
    pill.querySelector<HTMLElement>("[data-scroll-to-latest-jump]")!.click();
    const jumped = await settleAtBottom(log, start);
    await idle();
    const following = follower.following();
    const plain = document.createElement("div");
    plain.style.cssText = "position:fixed;left:0;top:0;width:440px;height:900px;overflow-y:auto";
    plain.innerHTML = '<div style="height:20000px"></div>';
    document.body.append(plain);
    plain.scrollTop = plain.scrollHeight - plain.clientHeight - distance;
    await frame();
    const nativeStart = performance.now();
    plain.scrollTo({ top: plain.scrollHeight, behavior: "smooth" });
    const native = await settleAtBottom(plain, nativeStart);
    return {
      width: box.width,
      height: box.height,
      bottomGap: Math.round(log.getBoundingClientRect().bottom - box.bottom),
      following,
      settledMs: jumped.ms,
      steps: jumped.steps,
      nativeMs: native.ms,
    };
  },
  /** A row the first render mounted grows wholly above the view: the rows in view stay put. */
  async growAbove() {
    const firstRender = await openAndScrollUp(300);
    const top = log.getBoundingClientRect().top;
    const row = mountedRows()
      .filter((element) => firstRender.has(element) && element.getBoundingClientRect().bottom < top)
      .at(-1)!;
    const seen = mountedRows().find((element) => element.getBoundingClientRect().top >= top)!;
    const before = place(seen);
    grow(row);
    await idle();
    return { following: follower.following(), moved: place(seen) - before };
  },
  /**
   * A jump of `by` px up a 30-turn chat: rows Solid kept but moved (a removal and an insertion)
   * must stay measured. One of them, put wholly above the view, grows: the view stays put.
   */
  async movedRows(by: number) {
    const unobserved = new Set<Element>();
    const unobserve = ResizeObserver.prototype.unobserve;
    ResizeObserver.prototype.unobserve = function (target: Element) {
      unobserved.add(target);
      unobserve.call(this, target);
    };
    setState(build(30));
    renderLog();
    flush();
    await idle();
    unobserved.clear();
    log.scrollTop -= by;
    await idle();
    const moved = mountedRows().filter((row) => unobserved.has(row));
    // A kept row (unobserved or not) taken wholly above the view.
    const target = moved[0] ?? mountedRows()[0]!;
    log.scrollTop += target.getBoundingClientRect().bottom - log.getBoundingClientRect().top + 50;
    await idle();
    const top = log.getBoundingClientRect().top;
    const seen = mountedRows().find((element) => element.getBoundingClientRect().top >= top)!;
    const before = place(seen);
    grow(target);
    await idle();
    return {
      unobservedMounted: moved.length,
      mounted: target.isConnected,
      moved: place(seen) - before,
    };
  },
  /**
   * The row the view's top cuts changes size: `0` a 300 px block inserted at its start, `1` an
   * image 300 px tall loading at its start, `2` a 300 px block at its end (an expansion below the
   * cut), `3` that block added in the frame the reader scrolls 150 px up, `4` a 300 px block at
   * its start in the frame the row above it grows 300 px. Returns how far the first element of
   * the row in view and the next row moved, and how far the view scrolled.
   */
  async growCut(kind: number) {
    await openAndScrollUp(300);
    const top = log.getBoundingClientRect().top;
    const row = mountedRows().find((element) => {
      const box = element.getBoundingClientRect();
      return box.top < top - 100 && box.bottom > top + 100;
    })!;
    const inner = [...row.querySelectorAll("*")].find(
      (element) => element.getBoundingClientRect().top >= top + 10,
    )!;
    const next = row.nextElementSibling!;
    const [innerBefore, nextBefore, scrollBefore] = [place(inner), place(next), log.scrollTop];
    const block = (): HTMLElement => {
      const element = document.createElement("div");
      element.style.height = "300px";
      return element;
    };
    if (kind >= 3) {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => {
          if (kind === 3) {
            log.scrollTop -= 150;
            row.append(block());
          } else {
            row.previousElementSibling!.append(block());
            row.prepend(block());
          }
          resolve();
        }),
      );
    } else if (kind === 1) {
      const image = document.createElement("img");
      image.src = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="300"/>')}`;
      row.prepend(image);
      await image.decode();
    } else if (kind === 0) row.prepend(block());
    else row.append(block());
    await idle();
    return {
      following: follower.following(),
      inner: place(inner) - innerBefore,
      next: place(next) - nextBefore,
      scrolled: Math.round(log.scrollTop - scrollBefore),
    };
  },
  /**
   * Search goes to a hit in a turn far above while the transcript's state is pending (`hold`),
   * resolved after `waitMs`: the hit is marked once its row is in the page, and is in view.
   */
  async revealHeld(waitMs: number) {
    let release!: (value: HelmState) => void;
    const [gate, setGate] = createSignal(false);
    setState(build(30));
    renderLog({
      hold: () => (gate() ? new Promise<HelmState>((resolve) => (release = resolve)) : state()),
    });
    flush();
    await idle();
    search.show();
    search.setQuery("Change 3:");
    flush();
    setGate(true);
    search.next();
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    release(state());
    await idle();
    const current = [...(CSS.highlights.get("karst-transcript-search-current") ?? [])][0] as
      | Range
      | undefined;
    const hit = state().messages.filter((message) => message.role === "user")[3]!.key;
    const box = current?.getBoundingClientRect();
    const view = log.getBoundingClientRect();
    return {
      text: current?.toString() ?? null,
      inView: box !== undefined && box.top >= view.top && box.bottom <= view.bottom,
      hitMounted: mountedRows().some((row) => row.dataset.activityTurn === hit),
    };
  },
  /**
   * Opens a 30-turn chat on a fresh page (the first render waits for Markdown's renderer) and
   * replaces it before that render lands: the rows still observed that are not in the page.
   */
  async discarded() {
    const observed = new Set<Element>();
    const { observe, unobserve } = ResizeObserver.prototype;
    ResizeObserver.prototype.observe = function (target: Element, options?: ResizeObserverOptions) {
      if (target.hasAttribute("data-transcript-row")) observed.add(target);
      observe.call(this, target, options);
    };
    ResizeObserver.prototype.unobserve = function (target: Element) {
      observed.delete(target);
      unobserve.call(this, target);
    };
    setState(build(30));
    renderLog();
    flush();
    // Another chat while the first render still waits: its rows are made and dropped unseen.
    await new Promise((resolve) => setTimeout(resolve, 0));
    setState(buildShort(40));
    flush();
    await idle();
    return {
      observed: observed.size,
      detached: [...observed].filter((row) => !row.isConnected).length,
    };
  },
  /** The empty chat's line leaves as the first turns arrive: rows cover the view to the bottom. */
  async emptyThenTurns() {
    renderLog({ emptyText: "Describe what to build." });
    flush();
    await idle();
    setState(buildShort(40));
    flush();
    await idle();
    const view = log.getBoundingClientRect();
    let covered = view.top;
    let gap = 0;
    for (const row of mountedRows()) {
      const box = row.getBoundingClientRect();
      if (box.bottom <= view.top || box.top >= view.bottom) continue;
      gap = Math.max(gap, box.top - covered);
      covered = Math.max(covered, box.bottom);
    }
    return {
      largestGap: Math.round(Math.max(gap, view.bottom - covered)),
      fromBottom: Math.round(log.scrollHeight - log.scrollTop - log.clientHeight),
    };
  },
  /**
   * A log as tall as its content (an application's `<CompactChat>` in a page section) is laid out
   * empty, then a reopened chat's turns arrive at once: how many of them mount, and the list's
   * top padding standing in for rows that did not.
   */
  async contentSized(turns = 12) {
    // The host carries `data-helm-shell` for the theme, whose `helm-override` layer fixes Studio's
    // flex column with `!important`; only an inline `!important` makes it a page section.
    host.style.setProperty("display", "block", "important");
    renderLog();
    flush();
    await idle();
    setState(buildShort(turns));
    flush();
    await idle();
    const list = content.querySelector<HTMLElement>("[data-helm-transcript]")!;
    return {
      mounted: mountedRows().length,
      paddingTop: list.style.paddingTop,
      scrollable: log.scrollHeight > log.clientHeight,
    };
  },
};

Object.assign(window, { bench, probe, motionProbe, benchReady: true });
