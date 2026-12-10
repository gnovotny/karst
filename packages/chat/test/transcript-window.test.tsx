// @vitest-environment jsdom
// The transcript's window (docs/specs/helm.md#panel-and-composer): which
// turns of a long chat mount, the rows it pins, the state that outlives a row, the activity panel's
// turn by key, and the final answer read by the status region. jsdom has no layout: the scroller's
// size comes from a stubbed box and a ResizeObserver the test fires; rows keep their estimated
// heights. Scrolling smoothness and real heights are the browser bench's
// (`tools/transcript-bench`).
import { render, type JSX } from "@solidjs/web";
import { createMemo, createRoot, createSignal, flush, Show } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { turnActivity, type ActivityTurn } from "../src/activity-model";
import { createBottomFollower, type BottomFollower } from "../src/follow-bottom";
import type {
  HelmAssistantMessage,
  HelmMessage,
  HelmToolPart,
  HelmUserMessage,
} from "../src/state";
import { ActivityPanelContext, Transcript, type ActivityPanel } from "../src/transcript";
import {
  createTranscriptSearch,
  findRanges,
  isSearchShortcut,
  searchTurns,
  TranscriptSearchContext,
  type TranscriptSearch,
} from "../src/transcript-search";
import {
  estimateMarkdownHeight,
  estimateTurnHeight,
  selectedIndexes,
  spokenText,
  TranscriptScrollContext,
  windowIndexes,
} from "../src/transcript-window";

// ---------------------------------------------------------------------------------------------
// A ResizeObserver the test fires, and a scroller with a box
// ---------------------------------------------------------------------------------------------

const observers = new Set<FakeResizeObserver>();
class FakeResizeObserver {
  readonly targets = new Set<Element>();
  constructor(readonly callback: ResizeObserverCallback) {
    observers.add(this);
  }
  observe(target: Element): void {
    this.targets.add(target);
  }
  unobserve(target: Element): void {
    this.targets.delete(target);
  }
  disconnect(): void {
    this.targets.clear();
  }
}

/** Reports `target`'s size to every observer watching it. */
function resize(target: Element, width: number, height: number): void {
  for (const observer of observers)
    if (observer.targets.has(target))
      observer.callback(
        [
          {
            target,
            borderBoxSize: [{ inlineSize: width, blockSize: height }],
            contentRect: { width, height },
          } as unknown as ResizeObserverEntry,
        ],
        observer as unknown as ResizeObserver,
      );
}

beforeEach(() => {
  observers.clear();
  (window as unknown as { ResizeObserver: unknown }).ResizeObserver = FakeResizeObserver;
});
/** Each mount's dispose: an undisposed window's virtualizer timers outlive the file's jsdom. */
const mounted = new Set<() => void>();
afterEach(() => {
  for (const dispose of mounted) dispose();
  mounted.clear();
  document.body.replaceChildren();
  delete (window as unknown as { ResizeObserver?: unknown }).ResizeObserver;
});

/**
 * A 400 x 600 scroller over 100,000 px of content. The transcript's list sits at the content's top,
 * so its box moves up as the scroller scrolls.
 */
function boxed(element: HTMLElement): void {
  Object.defineProperties(element, {
    clientHeight: { configurable: true, get: () => 600 },
    scrollHeight: { configurable: true, get: () => 100_000 },
  });
  element.getBoundingClientRect = () =>
    ({ top: 0, left: 0, width: 400, height: 600, right: 400, bottom: 600 }) as DOMRect;
  const box = (): DOMRect => {
    const top = -element.scrollTop;
    return { top, left: 0, width: 400, height: 0, right: 400, bottom: top } as DOMRect;
  };
  new MutationObserver(() => {
    const list = element.querySelector<HTMLElement>("[data-helm-transcript]");
    if (list !== null) list.getBoundingClientRect = box;
  }).observe(element, { childList: true, subtree: true });
}

/** Microtasks and flushes until the window's refresh and Solid's updates have run. */
async function settle(): Promise<void> {
  for (let round = 0; round < 6; round += 1) {
    await Promise.resolve();
    flush();
  }
}

// ---------------------------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------------------------

let ordinal = 0;
const nextKey = (): string => `m${String((ordinal += 1))}`;

function user(text: string): HelmUserMessage {
  const key = nextKey();
  return {
    role: "user",
    key,
    timestamp: 1000,
    parts: [{ kind: "text", key: `${key}:0`, text, final: true }],
  };
}

function answer(text: string, withTool = false): HelmAssistantMessage {
  const key = nextKey();
  const tool: HelmToolPart = {
    kind: "tool",
    key: `${key}:0`,
    toolCallId: `call-${key}`,
    toolName: "template_search",
    status: "completed",
    argsText: "{}",
    result: { content: [{ type: "text", text: "found" }] } as never,
  };
  return {
    role: "assistant",
    key,
    timestamp: 2000,
    parts: [
      ...(withTool ? [tool] : []),
      { kind: "text", key: `${key}:${withTool ? 1 : 0}`, text, final: true },
    ],
    provider: "test",
    model: "test",
    stopReason: "stop",
  };
}

/** `count` finished turns, each a prompt and an answer; every fifth has a tool row and a card. */
function chat(count: number): HelmMessage[] {
  return Array.from({ length: count }, (_, turn) => [
    user(`Turn ${String(turn)}`),
    answer(`Answer ${String(turn)}.\n\n${"A line of the answer.\n".repeat(20)}`, turn % 5 === 0),
  ]).flat();
}

interface Mounted {
  readonly host: HTMLElement;
  readonly scroller: HTMLElement;
  readonly follower: BottomFollower;
  readonly turns: () => string[];
  readonly scrollTo: (top: number) => Promise<void>;
}

async function mount(
  transcript: () => JSX.Element,
  options: { readonly following?: boolean } = {},
): Promise<Mounted> {
  const host = document.createElement("div");
  host.setAttribute("data-helm", "");
  document.body.append(host);
  let scroller!: HTMLElement;
  let follower!: BottomFollower;
  const dispose = render(() => {
    follower = createBottomFollower({ following: options.following ?? false });
    return (
      <div
        ref={(element: HTMLDivElement) => {
          boxed(element);
          scroller = element;
          follower.ref(element);
        }}
      >
        <div ref={follower.content}>
          <TranscriptScrollContext value={follower}>{transcript()}</TranscriptScrollContext>
        </div>
      </div>
    );
  }, host);
  mounted.add(dispose);
  // The catalog's Markdown loads its renderer first: the tree shows once it did.
  await vi.waitFor(() => {
    flush();
    expect(host.querySelector("[data-helm-transcript]")).not.toBeNull();
    expect(
      host.querySelector("[data-markdown-state]:not([data-markdown-state='ready'])"),
    ).toBeNull();
  });
  resize(scroller, 400, 600);
  // A browser fires `scroll` after the follower's write to `scrollTop`; jsdom does not.
  scroller.dispatchEvent(new Event("scroll"));
  await settle();
  return {
    host,
    scroller,
    follower,
    turns: () =>
      [...host.querySelectorAll<HTMLElement>("[data-activity-turn]")].map(
        (row) => row.dataset.activityTurn!,
      ),
    scrollTo: async (top) => {
      scroller.scrollTop = top;
      scroller.dispatchEvent(new Event("scroll"));
      await settle();
    },
  };
}

const keysOf = (messages: readonly HelmMessage[]): string[] =>
  turnActivity({
    messages,
    openQuestions: [],
    classifierWaiting: null,
    classifierTurn: null,
    running: false,
  }).map((turn) => turn.key);

// ---------------------------------------------------------------------------------------------
// The window
// ---------------------------------------------------------------------------------------------

describe("the window", () => {
  test("a long chat mounts the rows around the view; the list's padding stands in for the rest", async () => {
    const messages = chat(40);
    const keys = keysOf(messages);
    const view = await mount(() => <Transcript messages={messages} />);
    const mounted = view.turns();
    expect(mounted.length).toBeGreaterThan(0);
    expect(mounted.length).toBeLessThan(20);
    // At the top: the first rows, in reading order.
    expect(mounted).toEqual(keys.slice(0, mounted.length));
    const list = view.host.querySelector<HTMLElement>("[data-helm-transcript]")!;
    expect(list.getAttribute("aria-live")).toBe("off");
    expect(list.style.paddingTop).toBe("");
    // A reduced-motion rule that shortens every transition must not delay the spaces a frame.
    expect(list.style.transitionProperty).toBe("none");
    expect(Number.parseFloat(list.style.paddingBottom)).toBeGreaterThan(10_000);
    const first = view.host.querySelector("[data-activity-turn]")!;
    expect(first.getAttribute("aria-setsize")).toBe("40");
    expect(first.getAttribute("aria-posinset")).toBe("1");
    expect(first.getAttribute("data-transcript-row")).toBe(keys[0]);

    await view.scrollTo(30_000);
    const later = view.turns();
    expect(later).not.toContain(keys[0]);
    const index = keys.indexOf(later[0]!);
    expect(index).toBeGreaterThan(10);
    expect(later).toEqual(keys.slice(index, index + later.length));
    expect(Number.parseFloat(list.style.paddingTop)).toBeGreaterThan(10_000);
  });

  test("a scroll in the task that closes the transcript lays out nothing once gone", async () => {
    const view = await mount(() => <Transcript messages={chat(40)} />);
    const list = view.host.querySelector<HTMLElement>("[data-helm-transcript]")!;
    // Layout walks the list's rows: a refresh the scroll queued must not, once the transcript is
    // gone (after the file's jsdom is torn down, that walk throws).
    let walks = 0;
    const children = Object.getOwnPropertyDescriptor(Element.prototype, "children")!;
    Object.defineProperty(list, "children", {
      get() {
        walks += 1;
        return children.get!.call(this);
      },
    });
    view.scroller.scrollTop = 30_000;
    view.scroller.dispatchEvent(new Event("scroll"));
    walks = 0;
    for (const dispose of mounted) dispose();
    mounted.clear();
    await settle();
    expect(walks).toBe(0);
  });

  test("a follower starts the window at the end", async () => {
    const messages = chat(40);
    const keys = keysOf(messages);
    const view = await mount(() => <Transcript messages={messages} />, { following: true });
    expect(view.turns().at(-1)).toBe(keys.at(-1));
    expect(view.turns()).not.toContain(keys[0]);
  });

  test("the live turn stays mounted wherever the view is", async () => {
    const messages = [...chat(30), user("Now this")];
    const keys = keysOf(messages);
    const view = await mount(() => <Transcript messages={messages} running />);
    expect(view.turns()[0]).toBe(keys[0]);
    expect(view.turns().at(-1)).toBe(keys.at(-1));
    const live = view.host.querySelector(`[data-activity-turn="${keys.at(-1)!}"]`)!;
    expect(Number.parseFloat((live as HTMLElement).style.marginTop)).toBeGreaterThan(10_000);
  });

  test("the focused turn stays mounted while the view moves away, and leaves with the focus", async () => {
    const messages = chat(40);
    const keys = keysOf(messages);
    const view = await mount(() => <Transcript messages={messages} />);
    const button = view.host.querySelector<HTMLButtonElement>(
      `[data-activity-turn="${keys[0]!}"] [data-activity-view]`,
    )!;
    button.focus();
    expect(document.activeElement).toBe(button);
    await view.scrollTo(30_000);
    expect(view.turns()).toContain(keys[0]);
    expect(document.activeElement).toBe(button);
    button.blur();
    await settle();
    expect(view.turns()).not.toContain(keys[0]);
  });

  test("a selection keeps every turn from its start to its end mounted", async () => {
    const messages = chat(40);
    const keys = keysOf(messages);
    const view = await mount(() => <Transcript messages={messages} />);
    const rows = view.host.querySelectorAll("[data-activity-turn]");
    const range = document.createRange();
    range.setStart(rows[1]!, 0);
    range.setEnd(rows[3]!, 0);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
    await view.scrollTo(30_000);
    expect(view.turns().slice(0, 3)).toEqual(keys.slice(1, 4));
    document.getSelection()!.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
    await settle();
    expect(view.turns()).not.toContain(keys[1]);
  });

  test("the activity panel shows its turn after the row unmounted, and its focus return mounts the row again", async () => {
    const messages = chat(40);
    const keys = keysOf(messages);
    const side = document.createElement("div");
    document.body.append(side);
    let restore: (() => void) | undefined;
    const released: string[] = [];
    const [shown, setShown] = createSignal<string | null>(null, { ownedWrite: true });
    const panel: ActivityPanel = {
      sidebar: true,
      available: () => true,
      shown,
      view(key, content, restoreFocus) {
        setShown(key);
        restore = restoreFocus;
        render(content as never, side);
      },
      release: (key) => released.push(key),
    };
    const view = await mount(() => (
      <ActivityPanelContext value={panel}>
        <Transcript messages={messages} />
      </ActivityPanelContext>
    ));
    view.host
      .querySelector<HTMLButtonElement>(`[data-activity-turn="${keys[0]!}"] [data-activity-view]`)!
      .click();
    flush();
    (document.activeElement as HTMLElement | null)?.blur();
    await view.scrollTo(30_000);
    expect(view.turns()).not.toContain(keys[0]);
    expect(released).toEqual([]);
    expect(side.querySelector(`[data-activity-panel="${keys[0]!}"]`)).not.toBeNull();
    restore!();
    await settle();
    const button = view.host.querySelector(
      `[data-activity-turn="${keys[0]!}"] [data-activity-view]`,
    );
    expect(button).not.toBeNull();
    expect(document.activeElement).toBe(button);
    // Once the focus leaves it, the row follows the window again.
    (button as HTMLElement).blur();
    await settle();
    expect(view.turns()).not.toContain(keys[0]);
  });

  test("a turn's in-chat expand survives its row unmounting", async () => {
    const messages = chat(40);
    const keys = keysOf(messages);
    const view = await mount(() => <Transcript messages={messages} />);
    const toggle = () =>
      view.host.querySelector<HTMLButtonElement>(
        `[data-activity-turn="${keys[0]!}"] [data-activity-view]`,
      );
    toggle()!.click();
    flush();
    expect(toggle()!.getAttribute("aria-expanded")).toBe("true");
    toggle()!.blur();
    await view.scrollTo(30_000);
    expect(toggle()).toBeNull();
    await view.scrollTo(0);
    expect(toggle()!.getAttribute("aria-expanded")).toBe("true");
  });

  test("a transcript closed while its first render waits schedules no frames once gone", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const frames = vi.spyOn(window, "requestAnimationFrame");
    try {
      const dispose = render(() => {
        const follower = createBottomFollower();
        // Never ready: the first render's rows are made but never inserted.
        const waiting = createMemo(() => new Promise<string>(() => {}));
        return (
          <div ref={follower.ref}>
            <TranscriptScrollContext value={follower}>
              <Transcript messages={chat(10)} />
              {waiting()}
            </TranscriptScrollContext>
          </div>
        );
      }, host);
      await settle();
      expect(host.querySelector("[data-activity-turn]")).toBeNull();
      dispose();
      await new Promise((done) => setTimeout(done, 50));
      const after = frames.mock.calls.length;
      await new Promise((done) => setTimeout(done, 100));
      expect(frames.mock.calls.length).toBe(after);
    } finally {
      frames.mockRestore();
    }
  });

  test("a delta re-creates only its own turn, behind a turn the transcript hides", async () => {
    // Pi's provider input (`system`) before the first prompt: a turn that shows nothing.
    const system: HelmMessage = { role: "other", key: nextKey(), rawRole: "system" };
    const base = [system, ...chat(4)];
    const last = base.at(-1) as HelmAssistantMessage;
    const [messages, setMessages] = createSignal<readonly HelmMessage[]>(base, {
      ownedWrite: true,
    });
    let shown: (() => readonly ActivityTurn[]) | undefined;
    const search: TranscriptSearch = {
      ...createRoot(() => createTranscriptSearch()),
      attach: (transcript) => {
        shown = transcript.turns;
        return () => {};
      },
    };
    await mount(() => (
      <TranscriptSearchContext value={search}>
        <Transcript messages={messages()} />
      </TranscriptSearchContext>
    ));
    const before = shown!();
    expect(before).toHaveLength(4);
    setMessages([
      ...base.slice(0, -1),
      { ...last, parts: last.parts.map((part) => ({ ...part, text: "Changed." })) },
    ]);
    await settle();
    const after = shown!();
    expect(after.slice(0, 3)).toEqual(before.slice(0, 3));
    after.slice(0, 3).forEach((turn, index) => expect(turn).toBe(before[index]));
    expect(after[3]).not.toBe(before[3]);
  });

  test("the status region reads a turn's final answer when it ends, until another turn starts", async () => {
    const statuses: string[] = [];
    const go = user("Go");
    const streaming: HelmAssistantMessage = {
      ...answer("## Done\n\nThe **total** updates."),
      stopReason: "pending",
    };
    const [messages, setMessages] = createSignal<readonly HelmMessage[]>([go, streaming], {
      ownedWrite: true,
    });
    const [running, setRunning] = createSignal(true, { ownedWrite: true });
    await mount(() => (
      <Transcript
        messages={messages()}
        running={running()}
        onLiveStatus={(text) => statuses.push(text)}
      />
    ));
    setMessages([go, { ...streaming, stopReason: "stop" }]);
    setRunning(false);
    await settle();
    expect(statuses.at(-1)).toBe("Done\nThe total updates.");
    setMessages([go, { ...streaming, stopReason: "stop" }, user("Next")]);
    setRunning(true);
    await settle();
    expect(statuses.at(-1)).toBe("Starting…");
  });
});

// ---------------------------------------------------------------------------------------------
// Pure parts
// ---------------------------------------------------------------------------------------------

describe("pure parts", () => {
  test("pins join the view's range in order, without duplicates or indexes past the end", () => {
    expect(
      windowIndexes({ startIndex: 10, endIndex: 12, overscan: 1, count: 20 }, [0, 11, 25]),
    ).toEqual([0, 9, 10, 11, 12, 13]);
  });

  test("a selection's rows run from its start row to its end row; an end outside widens to the edge", () => {
    const list = document.createElement("ol");
    const rows = ["a", "b", "c", "d"].map((key) => {
      const row = document.createElement("li");
      row.setAttribute("data-transcript-row", key);
      row.textContent = key;
      list.append(row);
      return row;
    });
    const before = document.createElement("p");
    document.body.append(before, list);
    const index = (key: string) => ["a", "b", "c", "d"].indexOf(key);
    const range = document.createRange();
    range.setStart(rows[1]!.firstChild!, 0);
    range.setEnd(rows[2]!.firstChild!, 1);
    expect(selectedIndexes(list, range, index, 4)).toEqual([1, 2]);
    range.setStart(before, 0);
    expect(selectedIndexes(list, range, index, 4)).toEqual([0, 1, 2]);
    const outside = document.createRange();
    outside.selectNodeContents(before);
    expect(selectedIndexes(list, outside, index, 4)).toEqual([]);
  });

  test("the spoken answer drops Markdown marks, fences and table rules", () => {
    expect(
      spokenText(
        "## Change\n\nThe **form** uses `lineTotal`, see [docs](https://x).\n\n- one\n\n```ts\nconst a = 1;\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |",
      ),
    ).toBe("Change\nThe form uses lineTotal, see docs.\none\nconst a = 1;\nA B\n1 2");
  });

  test("estimates grow with the text, and a narrower view wraps a turn taller", () => {
    const short = estimateMarkdownHeight("One line.", 400);
    const long = estimateMarkdownHeight("A long line of text. ".repeat(40), 400);
    expect(long).toBeGreaterThan(short);
    const [turn] = turnActivity({
      messages: [user("Go"), answer("A long line of text. ".repeat(40))],
      openQuestions: [],
      classifierWaiting: null,
      classifierTurn: null,
      running: false,
    });
    expect(estimateTurnHeight(turn!, 300)).toBeGreaterThan(estimateTurnHeight(turn!, 600));
  });
});

// ---------------------------------------------------------------------------------------------
// Search (2.3, Q3): the model finds a turn the window has not mounted
// ---------------------------------------------------------------------------------------------

describe("search", () => {
  const marked: Record<string, Range[]> = {};
  beforeEach(() => {
    for (const name of Object.keys(marked)) delete marked[name];
    const highlights = {
      set: (name: string, value: { ranges: Range[] }) => (marked[name] = value.ranges),
      delete: (name: string) => delete marked[name],
    };
    (globalThis as { CSS?: unknown }).CSS = { highlights };
    (globalThis as { Highlight?: unknown }).Highlight = class {
      readonly ranges: Range[];
      priority = 0;
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }
    };
  });
  afterEach(() => {
    delete (globalThis as { CSS?: unknown }).CSS;
    delete (globalThis as { Highlight?: unknown }).Highlight;
  });

  /**
   * A turn whose word sits in text after its first tool call, before its answer: folded under the
   * card (text before the first step stays above the card).
   */
  function foldedTurn(word: string): HelmMessage[] {
    const reply = answer("Done.", true);
    const [call, ...rest] = reply.parts;
    return [
      user("Find it"),
      {
        ...reply,
        parts: [
          call!,
          { kind: "text", key: `${reply.key}:9`, text: `Looking for ${word} next.`, final: true },
          ...rest,
        ],
      },
    ];
  }

  test("a word in a turn far above the view is counted, revealed, unfolded and marked", async () => {
    const messages = [...chat(3), ...foldedTurn("zanzibar"), ...chat(36)];
    const keys = keysOf(messages);
    const search = createRoot(() => createTranscriptSearch());
    const view = await mount(
      () => (
        <TranscriptSearchContext value={search}>
          <Transcript messages={messages} />
        </TranscriptSearchContext>
      ),
      { following: true },
    );
    expect(view.turns()).not.toContain(keys[3]);
    search.show();
    search.setQuery("ZANZIBAR");
    flush();
    expect(search.total()).toBe(1);
    expect(search.current()).toBe(-1);
    search.next();
    await settle();
    await vi.waitFor(() => expect(marked["karst-transcript-search-current"]).toBeDefined());
    expect(search.current()).toBe(0);
    expect(view.turns()).toContain(keys[3]);
    // The view went to the hit: the log no longer holds the bottom.
    expect(view.follower.following()).toBe(false);
    const [current] = marked["karst-transcript-search-current"]!;
    expect(current!.toString()).toBe("zanzibar");
    expect(current!.startContainer.parentElement!.closest("[hidden]")).toBeNull();
    // Closing clears the marks, and the turn follows the window again: away from the view it
    // unmounts, and it mounts again folded.
    search.close();
    await settle();
    expect(marked["karst-transcript-search"]).toBeUndefined();
    expect(view.turns()).not.toContain(keys[3]);
    await view.scrollTo(0);
    expect(folded(view.host, keys[3]!, "zanzibar")).toBe(true);
  });

  /** Whether the text holding `word` in turn `key` is folded away; the turn must be mounted. */
  function folded(host: HTMLElement, key: string, word: string): boolean {
    const row = host.querySelector(`[data-activity-turn="${key}"]`);
    expect(row).not.toBeNull();
    const text = [...row!.querySelectorAll("[data-helm-part='text']")].find((part) =>
      part.textContent?.includes(word),
    );
    expect(text).toBeDefined();
    return text!.closest("[hidden]") !== null;
  }

  test("a turn search unfolded folds again at another turn's hit and on a new query", async () => {
    const messages = [...chat(2), ...foldedTurn("zanzibar"), ...foldedTurn("zanzibar"), ...chat(2)];
    const keys = keysOf(messages);
    const search = createRoot(() => createTranscriptSearch());
    const view = await mount(() => (
      <TranscriptSearchContext value={search}>
        <Transcript messages={messages} />
      </TranscriptSearchContext>
    ));
    search.show();
    search.setQuery("zanzibar");
    search.next();
    await settle();
    expect(folded(view.host, keys[2]!, "zanzibar")).toBe(false);
    expect(folded(view.host, keys[3]!, "zanzibar")).toBe(true);
    search.next();
    await settle();
    expect(folded(view.host, keys[2]!, "zanzibar")).toBe(true);
    expect(folded(view.host, keys[3]!, "zanzibar")).toBe(false);
    search.setQuery("zanzibar first");
    await settle();
    expect(folded(view.host, keys[3]!, "zanzibar")).toBe(true);
    search.close();
  });

  test("a turn search unfolded folds again when the reader moves on and no hit is left", async () => {
    const [messages, setMessages] = createSignal<readonly HelmMessage[]>(
      [...chat(2), ...foldedTurn("zanzibar"), ...chat(2)],
      { ownedWrite: true },
    );
    const key = keysOf(messages())[2]!;
    const search = createRoot(() => createTranscriptSearch());
    const view = await mount(() => (
      <TranscriptSearchContext value={search}>
        <Transcript messages={messages()} />
      </TranscriptSearchContext>
    ));
    search.show();
    search.setQuery("zanzibar");
    search.next();
    await settle();
    expect(folded(view.host, key, "zanzibar")).toBe(false);
    // The hit's text changes under the search (a turn's text is replaced).
    setMessages(
      messages().map((message) =>
        message.role !== "assistant"
          ? message
          : {
              ...message,
              parts: message.parts.map((part) =>
                part.kind === "text"
                  ? { ...part, text: part.text.replace("zanzibar", "elsewhere") }
                  : part,
              ),
            },
      ),
    );
    await settle();
    expect(search.total()).toBe(0);
    expect(search.current()).toBe(-1);
    search.next();
    await settle();
    expect(folded(view.host, key, "elsewhere")).toBe(true);
    search.close();
  });

  test("closing returns the focus to its turn, mounted again, when the control left the page", async () => {
    const messages = chat(40);
    const keys = keysOf(messages);
    const composer = document.createElement("textarea");
    document.body.append(composer);
    const search = createRoot(() =>
      createTranscriptSearch({ fallbackFocus: () => composer.focus() }),
    );
    const view = await mount(() => (
      <TranscriptSearchContext value={search}>
        <Transcript messages={messages} />
      </TranscriptSearchContext>
    ));
    const control = () =>
      view.host.querySelector<HTMLButtonElement>(
        `[data-activity-turn="${keys[0]!}"] [data-activity-view]`,
      );
    control()!.focus();
    search.show();
    // The field takes the focus, and the reader scrolls the turn away.
    control()!.blur();
    await view.scrollTo(30_000);
    expect(control()).toBeNull();
    search.close();
    await settle();
    expect(control()).not.toBeNull();
    expect(document.activeElement).toBe(control());
  });

  test("closing gives the focus to the fallback when its control is gone and held no turn", async () => {
    const composer = document.createElement("textarea");
    const outside = document.createElement("button");
    document.body.append(composer, outside);
    const search = createRoot(() =>
      createTranscriptSearch({ fallbackFocus: () => composer.focus() }),
    );
    await mount(() => (
      <TranscriptSearchContext value={search}>
        <Transcript messages={chat(3)} />
      </TranscriptSearchContext>
    ));
    outside.focus();
    search.show();
    outside.remove();
    search.close();
    expect(document.activeElement).toBe(composer);
  });

  test("the page is no longer watched once the hit rendered, nor once the transcript went", async () => {
    const messages = [...chat(2), user("alpha one"), answer("alpha two"), ...chat(2)];
    const search = createRoot(() => createTranscriptSearch());
    const [shown, setShown] = createSignal(true, { ownedWrite: true });
    const view = await mount(() => (
      <TranscriptSearchContext value={search}>
        <Show when={shown()}>
          <Transcript messages={messages} />
        </Show>
      </TranscriptSearchContext>
    ));
    search.show();
    search.setQuery("alpha");
    search.next();
    await vi.waitFor(() => expect(marked["karst-transcript-search-current"]).toBeDefined());
    const changed = async (): Promise<void> => {
      view.host.querySelector("[data-activity-turn]")!.append(document.createTextNode("alpha"));
      await new Promise((done) => requestAnimationFrame(() => done(null)));
      await settle();
    };
    // The page changing after the first pass (the window mounting the rows around the hit) is
    // marked once more; after that it is not watched.
    delete marked["karst-transcript-search"];
    await changed();
    expect(marked["karst-transcript-search"]).toBeDefined();
    delete marked["karst-transcript-search"];
    await changed();
    expect(marked["karst-transcript-search"]).toBeUndefined();
    // Going on to the next hit marks again; then the transcript goes (Helm's panel closes).
    search.next();
    await vi.waitFor(() => expect(marked["karst-transcript-search"]).toBeDefined());
    setShown(false);
    await settle();
    expect(marked["karst-transcript-search"]).toBeUndefined();
  });

  test("a bar mounted again leaves the focus where it is; one opened by show takes it", async () => {
    const search = createRoot(() => createTranscriptSearch());
    const elsewhere = document.createElement("button");
    const first = document.createElement("input");
    const second = document.createElement("input");
    document.body.append(elsewhere, first, second);
    search.show();
    search.input(first);
    await settle();
    expect(document.activeElement).toBe(first);
    elsewhere.focus();
    search.input(second);
    await settle();
    expect(document.activeElement).toBe(elsewhere);
  });

  test("a turn the search counted is not counted again while it keeps its object", () => {
    const [kept, changed] = turnActivity({
      messages: [user("alpha"), answer("one"), user("alpha"), answer("two")],
      openQuestions: [],
      classifierWaiting: null,
      classifierTurn: null,
      running: false,
    });
    const counted = new WeakMap();
    const first = searchTurns([kept!, changed!], "alpha", counted);
    const again = searchTurns([kept!, { ...changed! }], "alpha", counted);
    expect(again[0]).toBe(first[0]);
    expect(again[1]).not.toBe(first[1]);
    expect(again[1]).toEqual(first[1]);
  });

  test("next and previous wrap around the hits", async () => {
    const messages = [...chat(2), user("alpha one"), answer("alpha two"), ...chat(2)];
    const search = createRoot(() => createTranscriptSearch());
    await mount(() => (
      <TranscriptSearchContext value={search}>
        <Transcript messages={messages} />
      </TranscriptSearchContext>
    ));
    search.show();
    search.setQuery("alpha");
    flush();
    expect(search.total()).toBe(2);
    search.previous();
    expect(search.current()).toBe(1);
    search.next();
    expect(search.current()).toBe(0);
    search.close();
  });

  test("a steer, the person's bubble continuing a turn, is counted and marked", async () => {
    const messages = [...chat(2), user("Build it"), user("and use kiwi green"), answer("Done.")];
    const keys = keysOf(messages);
    const search = createRoot(() => createTranscriptSearch());
    await mount(() => (
      <TranscriptSearchContext value={search}>
        <Transcript messages={messages} />
      </TranscriptSearchContext>
    ));
    search.show();
    search.setQuery("kiwi");
    flush();
    expect(search.total()).toBe(1);
    search.next();
    await vi.waitFor(() => expect(marked["karst-transcript-search-current"]).toBeDefined());
    const [current] = marked["karst-transcript-search-current"]!;
    expect(current!.toString()).toBe("kiwi");
    expect(
      current!.startContainer.parentElement!.closest<HTMLElement>("[data-activity-turn]")!.dataset
        .activityTurn,
    ).toBe(keys[2]);
    search.close();
  });

  test("the model searches what a turn shows when unfolded, not tool inputs or results", () => {
    const messages = [user("Check **orders**"), answer("The `total` is [fixed](https://x).", true)];
    const [turn] = turnActivity({
      messages,
      openQuestions: [],
      classifierWaiting: null,
      classifierTurn: null,
      running: false,
    });
    expect(searchTurns([turn!], "orders")).toEqual([{ key: turn!.key, count: 1, folded: false }]);
    expect(searchTurns([turn!], "total is fixed")[0]?.count).toBe(1);
    expect(searchTurns([turn!], "found")).toEqual([]);
    expect(searchTurns([turn!], "   ")).toEqual([]);
  });

  test("page ranges span inline marks and line breaks, skip hidden text, and ignore case", () => {
    const root = document.createElement("div");
    root.innerHTML =
      '<p>The <strong>order</strong> form</p><p aria-hidden="true">order form</p><p>ORDER<br>form</p>';
    document.body.append(root);
    expect(findRanges(root, "order form").map((range) => range.toString())).toEqual([
      "order form",
      "ORDERform",
    ]);
  });

  test("any element but an inline one ends a line; query syntax is literal; case folds beyond ASCII", () => {
    const root = document.createElement("div");
    root.innerHTML =
      "<div>save</div><button>button</button>" +
      "<span>save</span><em>button</em>" +
      "<ul><li>École</li><li>a.b(c)</li></ul><p>axb c</p>" +
      "<p>inter<wbr>nationalisation <q>re</q><cite>ci</cite><dfn>ta</dfn><var>ti</var><samp>on</samp></p>";
    document.body.append(root);
    // Two blocks read as two lines; inline elements join their text into one word.
    const opener = (query: string) =>
      findRanges(root, query).map((range) => range.startContainer.parentElement!.tagName);
    expect(opener("save button")).toEqual(["DIV"]);
    expect(opener("savebutton")).toEqual(["SPAN"]);
    expect(findRanges(root, "école").map((range) => range.toString())).toEqual(["École"]);
    expect(findRanges(root, "a.b(c)").map((range) => range.toString())).toEqual(["a.b(c)"]);
    expect(findRanges(root, "[")).toEqual([]);
    // A word broken by an optional break is one word; phrasing elements stay inside the line.
    expect(findRanges(root, "internationalisation").map((range) => range.toString())).toEqual([
      "internationalisation",
    ]);
    expect(findRanges(root, "recitation").map((range) => range.toString())).toEqual(["recitation"]);
    root.remove();
  });

  test("Ctrl+F or Cmd+F opens it only with the focus in the panel", () => {
    const panel = document.createElement("aside");
    const field = document.createElement("input");
    panel.append(field);
    const outside = document.createElement("input");
    document.body.append(panel, outside);
    const key = (init: KeyboardEventInit) => new KeyboardEvent("keydown", { key: "f", ...init });
    field.focus();
    expect(isSearchShortcut(key({ ctrlKey: true }), panel)).toBe(true);
    expect(isSearchShortcut(key({ metaKey: true }), panel)).toBe(true);
    expect(isSearchShortcut(key({}), panel)).toBe(false);
    expect(isSearchShortcut(key({ ctrlKey: true, shiftKey: true }), panel)).toBe(false);
    outside.focus();
    expect(isSearchShortcut(key({ ctrlKey: true }), panel)).toBe(false);
  });
});
