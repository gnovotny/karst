/**
 * The document's page events: the exact record and its bounds, and what a document reports while
 * its chat is subscribed to a conversation (uncaught errors, unhandled rejections, `console.error`
 * and `console.warn`, route changes), with the caps on a noisy page.
 *
 * The view here is a plain event target with the members the reporter reads, except where an
 * error is raised by a listener of a document's event: there it is a jsdom window. What a
 * real browser dispatches (an `ErrorEvent`, a `PromiseRejectionEvent`, the Navigation API's events,
 * `pagehide` with a `keepalive` fetch) is a browser-lane case.
 */
import { JSDOM } from "jsdom";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import {
  encodeProjectPageEventsV1,
  ownProjectPageEventsV1,
  PROJECT_PAGE_EVENT_ADDRESS_MAX,
  PROJECT_PAGE_EVENT_TEXT_MAX,
  PROJECT_PAGE_EVENTS_ENTRIES_MAX,
  type ProjectPageEventV1,
} from "../src/project-browser-protocol";
import {
  createProjectPageEvents,
  PROJECT_PAGE_EVENTS_WINDOW_MAX,
  PROJECT_PAGE_EVENTS_WINDOW_MS,
} from "../src/project-page-events";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

interface Post {
  readonly entries: readonly ProjectPageEventV1[];
  readonly dropped: number;
  readonly keepalive: boolean;
}

/**
 * A document's view and transport; `navigation`: the view has the Navigation API; `answerAfter`:
 * the host answers each post that many milliseconds later.
 */
function page(
  options: {
    readonly navigation?: boolean;
    readonly coded?: boolean;
    readonly answerAfter?: number;
  } = {},
) {
  const target = new EventTarget();
  const listened = vi.spyOn(target, "addEventListener");
  const unlistened = vi.spyOn(target, "removeEventListener");
  const printed: { level: string; receiver: unknown; args: readonly unknown[] }[] = [];
  const original = {
    error(this: unknown, ...args: unknown[]) {
      printed.push({ level: "error", receiver: this, args });
    },
    warn(this: unknown, ...args: unknown[]) {
      printed.push({ level: "warn", receiver: this, args });
    },
  };
  const shown = { error: original.error, warn: original.warn };
  const location = { pathname: "/tasks", search: "?filter=open", hash: "#top" };
  const navigation = options.navigation === true ? new EventTarget() : undefined;
  const view = Object.assign(target, {
    console: shown,
    location,
    setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
    clearTimeout: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
    ...(navigation === undefined ? {} : { navigation }),
  });
  const posts: Post[] = [];
  /** Each post's answer, in order: settled by the case. */
  const answers: { resolve(): void; reject(error: Error): void }[] = [];
  let held = false;
  /** Faults the document already posted as coded diagnostics. */
  const coded = new Set<string>();
  /** An agent preview step is shown (`ProjectBrowserTransport.previewShown`). */
  let previewShown = false;
  const transport = {
    previewShown: () => previewShown,
    postPageEvents: vi.fn(
      (entries: readonly ProjectPageEventV1[], dropped: number, keepalive?: boolean) => {
        posts.push({ entries: [...entries], dropped, keepalive: keepalive === true });
        if (options.answerAfter !== undefined)
          return new Promise<void>((resolve) => setTimeout(resolve, options.answerAfter));
        if (!held) return Promise.resolve();
        return new Promise<void>((resolve, reject) => answers.push({ resolve, reject }));
      },
    ),
    ...(options.coded === false
      ? {}
      : {
          reportedCoded: (fault: { code?: string; message?: string }) =>
            coded.has(fault.code ?? "") || coded.has(fault.message ?? ""),
        }),
  };
  const events = createProjectPageEvents({ view: view as unknown as Window, transport });
  const dispatch = (
    type: string,
    members: Record<string, unknown> = {},
    on: EventTarget = target,
  ) => on.dispatchEvent(Object.assign(new Event(type), members));
  return {
    events,
    view,
    shown,
    original,
    printed,
    location,
    navigation,
    listened,
    unlistened,
    posts,
    answers,
    coded,
    transport,
    hold: () => {
      held = true;
    },
    showPreview: (shown: boolean) => {
      previewShown = shown;
    },
    thrown: (error: unknown, message?: string) =>
      dispatch("error", { error, ...(message === undefined ? {} : { message }) }),
    rejected: (reason: unknown) => dispatch("unhandledrejection", { reason }),
    dispatch,
    /** The task a queued post takes, and the answer of a post that is not held. */
    // 1 ms: fake timers run a zero-delay timer set during a tick at the next millisecond.
    task: () => vi.advanceTimersByTimeAsync(1),
    /** Every entry posted so far. */
    entries: () => posts.flatMap((post) => post.entries),
  };
}

const DOCUMENT: ProjectPageEventV1 = { kind: "document", address: "/tasks?filter=open#top" };

describe("the record", () => {
  const entries: ProjectPageEventV1[] = [
    DOCUMENT,
    { kind: "error", text: "TypeError: x is undefined" },
    { kind: "rejection", text: "Error: save failed" },
    { kind: "console", level: "warn", text: "slow list" },
    { kind: "route", address: "/settings?tab=profile#name" },
  ];

  it("encodes a record its exact decoder admits unchanged, with the count only when something was left out", () => {
    expect(ownProjectPageEventsV1(JSON.parse(encodeProjectPageEventsV1(entries, 3)!))).toEqual({
      revision: 1,
      entries,
      dropped: 3,
    });
    expect(JSON.parse(encodeProjectPageEventsV1(entries)!)).toEqual({ revision: 1, entries });
  });

  it(`cuts a text at ${String(PROJECT_PAGE_EVENT_TEXT_MAX)} and an address at ${String(PROJECT_PAGE_EVENT_ADDRESS_MAX)} characters without splitting a pair, keeps at most ${String(PROJECT_PAGE_EVENTS_ENTRIES_MAX)} entries, and encodes nothing for none`, () => {
    const long = `${"x".repeat(PROJECT_PAGE_EVENT_TEXT_MAX - 1)}\u{1F600}tail`;
    const sent = ownProjectPageEventsV1(
      JSON.parse(
        encodeProjectPageEventsV1([
          { kind: "error", text: long },
          { kind: "route", address: `/${"a".repeat(PROJECT_PAGE_EVENT_ADDRESS_MAX + 10)}` },
          { kind: "console", level: "error", text: "" },
          ...Array.from({ length: 30 }, (): ProjectPageEventV1 => ({ kind: "error", text: "e" })),
        ])!,
      ),
    );
    expect(sent.entries).toHaveLength(PROJECT_PAGE_EVENTS_ENTRIES_MAX - 1);
    expect(sent.entries[0]).toEqual({
      kind: "error",
      text: "x".repeat(PROJECT_PAGE_EVENT_TEXT_MAX - 1),
    });
    expect((sent.entries[1] as { address: string }).address).toHaveLength(
      PROJECT_PAGE_EVENT_ADDRESS_MAX,
    );
    expect(encodeProjectPageEventsV1([])).toBeUndefined();
    expect(encodeProjectPageEventsV1([{ kind: "error", text: "" }])).toBeUndefined();
    // A count with no entry left is a record of its own.
    expect(ownProjectPageEventsV1(JSON.parse(encodeProjectPageEventsV1([], 4)!))).toEqual({
      revision: 1,
      entries: [],
      dropped: 4,
    });
    expect(JSON.parse(encodeProjectPageEventsV1([{ kind: "error", text: "" }], 4)!)).toEqual({
      revision: 1,
      entries: [],
      dropped: 4,
    });
  });

  it("refuses an unknown member, a wrong kind or level, an empty list without a count, an over-long list, and a count that is not positive", () => {
    const refused = (value: unknown) => expect(() => ownProjectPageEventsV1(value)).toThrow();
    refused({ revision: 1, entries, surplus: true });
    refused({ revision: 2, entries });
    refused({ revision: 1, entries: [] });
    refused({ revision: 1, entries: [{ kind: "log", text: "x" }] });
    refused({ revision: 1, entries: [{ kind: "console", level: "info", text: "x" }] });
    refused({ revision: 1, entries: [{ kind: "error", text: "x", stack: "at App" }] });
    refused({ revision: 1, entries: [{ kind: "route", address: "" }] });
    refused({ revision: 1, entries: Array.from({ length: 21 }, () => entries[1]) });
    refused({ revision: 1, entries, dropped: 0 });
    refused({ revision: 1, entries, dropped: 1.5 });
    refused({ revision: 1, entries: [], dropped: 0 });
    // `preview` is `true` or absent, and only on an error, a rejection or a console call.
    refused({ revision: 1, entries: [{ kind: "error", text: "x", preview: false }] });
    refused({
      revision: 1,
      entries: [{ kind: "console", level: "warn", text: "x", preview: "yes" }],
    });
    refused({ revision: 1, entries: [{ ...DOCUMENT, preview: true }] });
    expect(
      ownProjectPageEventsV1({
        revision: 1,
        entries: [{ kind: "rejection", text: "x", preview: true }],
      }).entries,
    ).toEqual([{ kind: "rejection", text: "x", preview: true }]);
    expect(ownProjectPageEventsV1({ revision: 1, entries: [], dropped: 2 })).toEqual({
      revision: 1,
      entries: [],
      dropped: 2,
    });
  });
});

describe("while off", () => {
  it("holds only the capture listeners that follow dispatch, no console wrapper, and posts nothing", async () => {
    const p = page();
    // From the shell's boot, before app code: the capture phase of the events whose dispatch it
    // follows, to tell whose listener threw.
    const tracking = p.listened.mock.calls.map(([type, , capture]) => [type, capture]);
    expect(tracking.every(([, capture]) => capture === true)).toBe(true);
    expect(tracking.map(([type]) => type)).toEqual(
      expect.arrayContaining([
        "click",
        "keydown",
        "pointerdown",
        "input",
        "submit",
        "host:navigate",
      ]),
    );
    expect(p.shown).toEqual(p.original);
    p.rejected(new Error("nobody listens"));
    p.shown.error("printed only");
    p.events.report(false);
    await p.task();
    expect(p.listened).toHaveBeenCalledTimes(tracking.length);
    expect(p.posts).toEqual([]);
    expect(p.printed).toHaveLength(1);
  });

  it("stays off on a transport that cannot post page events", () => {
    const target = new EventTarget();
    const listened = vi.spyOn(target, "addEventListener");
    const shown = { error: () => undefined, warn: () => undefined };
    const error = shown.error;
    const events = createProjectPageEvents({
      view: Object.assign(target, { console: shown }) as unknown as Window,
      transport: {},
    });
    events.report(true);
    expect(listened).not.toHaveBeenCalled();
    expect(shown.error).toBe(error);
  });

  it("turned off again, removes every listener, puts the console back and forgets what it queued", async () => {
    const p = page();
    // The dispatch trackers stay for the document's life.
    const booted = p.listened.mock.calls.length;
    p.events.report(true);
    const added = p.listened.mock.calls.slice(booted).map(([type, listener]) => [type, listener]);
    expect(added.map(([type]) => type)).toEqual([
      "error",
      "unhandledrejection",
      "pagehide",
      "popstate",
      "hashchange",
    ]);
    const wrapped = p.shown.error;
    p.thrown(new Error("queued, never sent"));
    p.events.report(false);
    expect(p.unlistened.mock.calls.map(([type, listener]) => [type, listener])).toEqual(added);
    expect(p.shown).toEqual(p.original);
    await p.task();
    expect(p.posts).toEqual([]);
    // A wrapper another script kept passes the call through and reports nothing.
    wrapped("late");
    p.rejected(new Error("nobody listens"));
    await p.task();
    expect(p.printed.map((call) => call.args)).toEqual([["late"]]);
    expect(p.posts).toEqual([]);
    // On again: the document already said it is there.
    p.events.report(true);
    p.shown.warn("again");
    await p.task();
    expect(p.entries()).toEqual([{ kind: "console", level: "warn", text: "again" }]);
  });

  it("leaves a console method another script replaced meanwhile", () => {
    const p = page();
    p.events.report(true);
    const theirs = () => undefined;
    p.shown.error = theirs;
    p.events.report(false);
    expect(p.shown.error).toBe(theirs);
    expect(p.shown.warn).toBe(p.original.warn);
  });
});

describe("while on", () => {
  it("says once that the document is there, with its whole address, a task after reporting begins", async () => {
    const p = page();
    p.events.report(true);
    p.events.report(true);
    expect(p.posts).toEqual([]);
    await p.task();
    expect(p.posts).toEqual([{ entries: [DOCUMENT], dropped: 0, keepalive: false }]);
  });

  it("posts an uncaught error and an unhandled rejection as they happen, by what the thrown value says of itself", async () => {
    const p = page();
    p.events.report(true);
    await p.task();
    p.thrown(new TypeError("x is undefined"), "Uncaught TypeError: x is undefined");
    await p.task();
    p.rejected(Object.assign(new Error("save failed"), { name: "SaveError" }));
    await p.task();
    // A value with no message, and none at all: the event's own message, or the value printed.
    p.thrown(undefined, "Script error.");
    p.rejected({ status: 500 });
    p.rejected(undefined);
    p.rejected("plain text");
    await p.task();
    expect(p.posts.slice(1).map((post) => post.entries)).toEqual([
      [{ kind: "error", text: "TypeError: x is undefined" }],
      [{ kind: "rejection", text: "SaveError: save failed" }],
      [
        { kind: "error", text: "Script error." },
        { kind: "rejection", text: '{"status":500}' },
        { kind: "rejection", text: "undefined" },
        { kind: "rejection", text: "plain text" },
      ],
    ]);
  });

  it("marks an error, a rejection and a console call recorded while an agent preview step is shown, and nothing else", async () => {
    const p = page();
    p.events.report(true);
    await p.task();
    p.showPreview(true);
    p.thrown(new TypeError("x is undefined"));
    p.rejected(new Error("save failed"));
    p.shown.warn("slow list");
    p.location.pathname = "/done";
    p.dispatch("popstate");
    p.showPreview(false);
    p.thrown(new TypeError("y is undefined"));
    await p.task();
    expect(p.entries().slice(1)).toEqual([
      { kind: "error", text: "TypeError: x is undefined", preview: true },
      { kind: "rejection", text: "Error: save failed", preview: true },
      { kind: "console", level: "warn", text: "slow list", preview: true },
      { kind: "route", address: "/done?filter=open#top" },
      { kind: "error", text: "TypeError: y is undefined" },
    ]);
  });

  it("reports console.error and console.warn after the console printed them, unchanged: same receiver, arguments and throw", async () => {
    const p = page();
    p.events.report(true);
    await p.task();
    const cyclic: Record<string, unknown> = { name: "loop" };
    cyclic.self = cyclic;
    const list = [1, "two", null];
    p.shown.error.call(p.shown, "failed %s", { id: 7 }, new RangeError("out of range"), list);
    p.shown.warn("cyclic", cyclic, 3, undefined, () => undefined);
    expect(p.printed).toEqual([
      {
        level: "error",
        receiver: p.shown,
        args: ["failed %s", { id: 7 }, expect.any(RangeError), list],
      },
      {
        level: "warn",
        receiver: p.shown,
        args: ["cyclic", cyclic, 3, undefined, expect.anything()],
      },
    ]);
    await p.task();
    expect(p.posts[1]!.entries).toEqual([
      {
        kind: "console",
        level: "error",
        text: 'failed %s {"id":7} RangeError: out of range [1,"two",null]',
      },
      {
        kind: "console",
        level: "warn",
        text: "cyclic [object Object] 3 undefined [object Function]",
      },
    ]);

    // The console's own throw reaches the caller, and the call is still reported.
    const broken = page();
    broken.shown.error = () => {
      throw new Error("console is gone");
    };
    broken.events.report(true);
    expect(() => broken.shown.error("still reported")).toThrow("console is gone");
    await broken.task();
    expect(broken.entries()).toEqual([
      DOCUMENT,
      { kind: "console", level: "error", text: "still reported" },
    ]);
  });

  it(`cuts a text at ${String(PROJECT_PAGE_EVENT_TEXT_MAX)} characters and bounds what it reads of one argument`, async () => {
    const p = page();
    p.events.report(true);
    p.shown.error("x".repeat(600));
    p.thrown(new Error("y".repeat(600)));
    // An object of many values is not walked to its end.
    p.shown.warn(Array.from({ length: 10_000 }, (_, at) => at));
    await p.task();
    const [, cut, thrown, large] = p.entries() as { text: string }[];
    expect(cut!.text).toBe("x".repeat(PROJECT_PAGE_EVENT_TEXT_MAX));
    expect(thrown!.text).toBe(`Error: ${"y".repeat(PROJECT_PAGE_EVENT_TEXT_MAX - 7)}`);
    expect(large!.text).toBe("[object Array]");
  });

  it("does not report a fault the document already posted as a coded diagnostic: not its console line, not its rethrow", async () => {
    const p = page();
    p.events.report(true);
    await p.task();
    // The kernel's halt: the diagnostic is posted, then the fault is printed and thrown.
    const cause = Object.assign(new Error("board query failed"), {
      code: "KST_INTERPRETED_FORM_UNSUPPORTED",
    });
    p.coded.add("KST_INTERPRETED_FORM_UNSUPPORTED");
    p.shown.error("Uncaught error in Board", cause);
    p.thrown(cause);
    p.rejected(cause);
    // Matched by its message alone.
    p.coded.add("the list did not load");
    p.rejected(new Error("the list did not load"));
    await p.task();
    expect(p.posts).toHaveLength(1);
    expect(p.printed).toHaveLength(1);
    // Another fault is reported.
    p.thrown(new Error("not coded"));
    await p.task();
    expect(p.posts[1]!.entries).toEqual([{ kind: "error", text: "Error: not coded" }]);
  });

  it("reports an error printed and then thrown as one entry, its console line", async () => {
    const p = page({ coded: false });
    p.events.report(true);
    await p.task();
    const error = new Error("printed, then thrown");
    p.shown.error(error);
    p.thrown(error);
    p.rejected(error);
    // Another error of the same text is another event.
    p.thrown(new Error("printed, then thrown"));
    await p.task();
    expect(p.posts[1]!.entries).toEqual([
      { kind: "console", level: "error", text: "Error: printed, then thrown" },
      { kind: "error", text: "Error: printed, then thrown" },
    ]);
  });

  it("reports every console line that prints the same error, and every throw of an error no line printed", async () => {
    const p = page({ coded: false });
    p.events.report(true);
    await p.task();
    const error = new Error("the save did not go through");
    p.shown.error("retry failed", error);
    p.shown.warn("retry failed", error);
    p.shown.error("retry failed", error);
    const thrown = new Error("thrown twice");
    p.thrown(thrown);
    p.rejected(thrown);
    await p.task();
    expect(p.posts[1]!.entries).toEqual([
      { kind: "console", level: "error", text: "retry failed Error: the save did not go through" },
      { kind: "console", level: "warn", text: "retry failed Error: the save did not go through" },
      { kind: "console", level: "error", text: "retry failed Error: the save did not go through" },
      { kind: "error", text: "Error: thrown twice" },
      { kind: "rejection", text: "Error: thrown twice" },
    ]);
  });

  it("reports a route change with its path, query and hash, once per address", async () => {
    const p = page({ navigation: true });
    p.events.report(true);
    expect(
      p.listened.mock.calls.flatMap(([type, , capture]) => (capture === true ? [] : [type])),
    ).toEqual(["error", "unhandledrejection", "pagehide"]);
    await p.task();
    Object.assign(p.location, { pathname: "/orders", search: "?page=2", hash: "#totals" });
    p.dispatch("currententrychange", {}, p.navigation);
    // The same address again (a `replaceState` that changes only state) is no change.
    p.dispatch("currententrychange", {}, p.navigation);
    Object.assign(p.location, { hash: "" });
    p.dispatch("currententrychange", {}, p.navigation);
    await p.task();
    expect(p.posts[1]!.entries).toEqual([
      { kind: "route", address: "/orders?page=2#totals" },
      { kind: "route", address: "/orders?page=2" },
    ]);

    // Without the Navigation API: a traversal and a hash change.
    const plain = page();
    plain.events.report(true);
    await plain.task();
    Object.assign(plain.location, { pathname: "/orders", search: "", hash: "" });
    plain.dispatch("popstate");
    Object.assign(plain.location, { hash: "#totals" });
    plain.dispatch("hashchange");
    plain.dispatch("popstate");
    await plain.task();
    expect(plain.posts[1]!.entries).toEqual([
      { kind: "route", address: "/orders" },
      { kind: "route", address: "/orders#totals" },
    ]);
  });

  it("records a Karst key link's address without its key", async () => {
    const p = page({ navigation: true });
    p.events.report(true);
    await p.task();
    Object.assign(p.location, {
      pathname: "/",
      search: "",
      hash: "#top&karst-key=sk-or-v1-secret",
    });
    p.dispatch("currententrychange", {}, p.navigation);
    await p.task();
    expect(p.posts[1]!.entries).toEqual([{ kind: "route", address: "/#top" }]);
    expect(JSON.stringify(p.posts)).not.toContain("sk-or-v1-secret");
  });
});

describe("reported()", () => {
  it("resolves at once while off, and while nothing is queued or in flight", async () => {
    const p = page();
    await p.events.reported();
    p.events.report(true);
    await p.task();
    await p.events.reported();
    expect(p.posts).toHaveLength(1);
  });

  it("sends what is queued without waiting for the task, and resolves when the host answered every post", async () => {
    const p = page({ coded: false });
    p.events.report(true);
    await p.task();
    p.hold();
    p.thrown(new Error("thrown as the route mounted"));
    let done = false;
    void p.events.reported().then(() => {
      done = true;
    });
    // Posted in the same task; the answer is still out.
    expect(p.posts[1]).toEqual({
      entries: [{ kind: "error", text: "Error: thrown as the route mounted" }],
      dropped: 0,
      keepalive: false,
    });
    // An event during the post goes in the next one, which is waited for too.
    p.shown.warn("recorded meanwhile");
    await p.task();
    expect(done).toBe(false);
    p.answers[0]!.resolve();
    await p.task();
    expect(p.posts).toHaveLength(3);
    expect(done).toBe(false);
    // A post that fails ends the wait as one that succeeds does.
    p.answers[1]!.reject(new Error("offline"));
    await p.task();
    expect(done).toBe(true);
  });
});

describe("a noisy page", () => {
  it(`sends at most ${String(PROJECT_PAGE_EVENTS_ENTRIES_MAX)} entries a post, one post at a time`, async () => {
    const p = page();
    p.hold();
    p.events.report(true);
    for (let at = 0; at < 44; at += 1) p.shown.warn(`w${String(at)}`);
    await p.task();
    expect(p.posts).toHaveLength(1);
    expect(p.posts[0]!.entries).toHaveLength(PROJECT_PAGE_EVENTS_ENTRIES_MAX);
    expect(p.posts[0]!.entries[0]).toEqual(DOCUMENT);
    // More happens while the post is in flight: nothing else is sent until it answers.
    p.shown.warn("w44");
    await p.task();
    expect(p.posts).toHaveLength(1);
    p.answers[0]!.resolve();
    await p.task();
    expect(p.posts).toHaveLength(2);
    p.answers[1]!.resolve();
    await p.task();
    expect(p.posts.map((post) => post.entries.length)).toEqual([20, 20, 6]);
    expect(p.entries().slice(1)).toEqual(
      Array.from({ length: 45 }, (_, at) => ({
        kind: "console",
        level: "warn",
        text: `w${String(at)}`,
      })),
    );
    expect(p.posts.every((post) => post.dropped === 0 && !post.keepalive)).toBe(true);
  });

  it(`queues at most ${String(PROJECT_PAGE_EVENTS_WINDOW_MAX)} events per ${String(PROJECT_PAGE_EVENTS_WINDOW_MS / 1000)} s and only counts the rest; the count rides the next post or goes alone`, async () => {
    const p = page();
    p.events.report(true);
    // A logger in a loop: the console still prints every call.
    for (let at = 0; at < 1000; at += 1) p.shown.error(`loop ${String(at)}`);
    // A call past the cap is counted without being printed to text.
    const unread = { toJSON: vi.fn(() => "read") };
    p.shown.error(unread);
    expect(unread.toJSON).not.toHaveBeenCalled();
    expect(p.printed).toHaveLength(1001);
    await p.task();
    await p.task();
    await p.task();
    expect(p.posts.map((post) => [post.entries.length, post.dropped])).toEqual([
      [20, 1002 - PROJECT_PAGE_EVENTS_WINDOW_MAX],
      [20, 0],
      [20, 0],
    ]);
    // Later in the same window: counted, not sent; the count goes alone when the window ends.
    p.shown.error("still looping");
    await p.task();
    expect(p.posts).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(PROJECT_PAGE_EVENTS_WINDOW_MS);
    expect(p.posts[3]).toEqual({ entries: [], dropped: 1, keepalive: false });
    // The next window sends again; nothing was left out since the last post.
    p.shown.error("after the window");
    await p.task();
    expect(p.posts[4]).toEqual({
      entries: [{ kind: "console", level: "error", text: "after the window" }],
      dropped: 0,
      keepalive: false,
    });
  });

  it("posts the count of a flood that queues nothing after it on its own", async () => {
    const p = page();
    p.hold();
    p.events.report(true);
    // The window's 60 events (the document entry among them) go out, 20 a post.
    for (let at = 0; at < PROJECT_PAGE_EVENTS_WINDOW_MAX - 1; at += 1)
      p.shown.error(`e${String(at)}`);
    await p.task();
    for (let post = 0; post < 3; post += 1) {
      p.answers[post]!.resolve();
      await p.task();
    }
    // 40 more in the same window, then nothing: the count goes alone when the window ends.
    for (let at = 0; at < 40; at += 1) p.shown.error(`over ${String(at)}`);
    await p.task();
    expect(p.posts).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(PROJECT_PAGE_EVENTS_WINDOW_MS);
    expect(p.posts.map((post) => [post.entries.length, post.dropped])).toEqual([
      [20, 0],
      [20, 0],
      [20, 0],
      [0, 40],
    ]);
    // reported() waits for the count's post too.
    let done = false;
    void p.events.reported().then(() => {
      done = true;
    });
    await p.task();
    expect(done).toBe(false);
    p.answers[3]!.resolve();
    await p.task();
    expect(done).toBe(true);
    expect(p.posts).toHaveLength(4);
  });

  it("a sustained flood posts a bounded number of times per window, loses no count, and reported() resolves under it", async () => {
    const p = page({ answerAfter: 5 });
    p.events.report(true);
    let events = 0;
    // An error every millisecond, for three windows.
    const loop = setInterval(() => {
      events += 1;
      p.shown.error("frame");
    }, 1);
    await vi.advanceTimersByTimeAsync(3 * PROJECT_PAGE_EVENTS_WINDOW_MS);
    // Per window: at most one post per queued event (the cap) and at most one count alone.
    expect(p.posts.filter((post) => post.entries.length === 0).length).toBeLessThanOrEqual(3);
    expect(p.posts.length).toBeLessThanOrEqual(3 * (PROJECT_PAGE_EVENTS_WINDOW_MAX + 1) + 1);
    let done = false;
    void p.events.reported().then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(done).toBe(true);
    clearInterval(loop);
    const last = p.events.reported();
    await vi.advanceTimersByTimeAsync(100);
    await last;
    // Every event is posted or counted, the document's own entry among them.
    const reported = p.posts.reduce((sum, post) => sum + post.entries.length + post.dropped, 0);
    expect(reported).toBe(events + 1);
  });

  it("reported() sends a count nothing posted yet at once", async () => {
    const p = page();
    p.events.report(true);
    for (let at = 0; at < PROJECT_PAGE_EVENTS_WINDOW_MAX + 2; at += 1) p.shown.error("x");
    await p.task();
    await p.task();
    await p.task();
    expect(p.posts.map((post) => post.dropped)).toEqual([3, 0, 0]);
    p.shown.error("x");
    await p.events.reported();
    expect(p.posts.at(-1)).toEqual({ entries: [], dropped: 1, keepalive: false });
  });

  it("does not send a failed post again: the next post counts what the host missed", async () => {
    const p = page();
    p.hold();
    p.events.report(true);
    p.shown.warn("lost");
    await p.task();
    p.answers[0]!.reject(new Error("HTTP 503"));
    await p.task();
    expect(p.posts).toHaveLength(1);
    p.shown.warn("kept");
    await p.task();
    expect(p.posts[1]).toEqual({
      entries: [{ kind: "console", level: "warn", text: "kept" }],
      dropped: 2,
      keepalive: false,
    });
  });

  it("on pagehide sends what is queued in one keepalive post, its newest entries, also with a post in flight", async () => {
    const p = page();
    p.hold();
    p.events.report(true);
    await p.task();
    expect(p.posts).toHaveLength(1);
    for (let at = 0; at < 25; at += 1) p.shown.error(`e${String(at)}`);
    p.dispatch("pagehide");
    expect(p.posts).toHaveLength(2);
    expect(p.posts[1]).toEqual({
      entries: Array.from({ length: 20 }, (_, at) => ({
        kind: "console",
        level: "error",
        text: `e${String(at + 5)}`,
      })),
      dropped: 5,
      keepalive: true,
    });
    // Nothing queued: no post.
    p.dispatch("pagehide");
    expect(p.posts).toHaveLength(2);
  });

  it("on pagehide sends a count with nothing queued on its own", async () => {
    const p = page();
    p.events.report(true);
    for (let at = 0; at < PROJECT_PAGE_EVENTS_WINDOW_MAX - 1; at += 1) p.shown.error("x");
    await p.task();
    await p.task();
    await p.task();
    expect(p.posts).toHaveLength(3);
    p.shown.error("over the cap");
    p.dispatch("pagehide");
    expect(p.posts[3]).toEqual({ entries: [], dropped: 1, keepalive: true });
  });
});

describe("an error Helm's own code raises", () => {
  /**
   * jsdom's window with Helm's aside and the app mount; `entries` reads what was posted. A
   * listener's error reaches the window's `error` listeners while its event is dispatched, as in a
   * browser.
   */
  function document_(beforeReporting?: (window: Window & typeof globalThis) => void) {
    const { window } = new JSDOM(
      '<aside data-helm-shell><div data-helm><button id="helm">Send</button></div></aside>' +
        '<div data-project-application><button id="app">Add</button></div>',
      { url: "http://app.test/tasks" },
    );
    const { document } = window;
    const posted: ProjectPageEventV1[] = [];
    const events = createProjectPageEvents({
      view: window as unknown as Window,
      transport: {
        postPageEvents: (entries: readonly ProjectPageEventV1[]) => {
          posted.push(...entries);
          return Promise.resolve();
        },
      },
    });
    // App code that runs between the shell's boot and the chat's subscription.
    beforeReporting?.(window);
    events.report(true);
    // jsdom prints an error no listener cancelled; the test reads the posts.
    const cancel = (event: Event) => event.preventDefault();
    window.addEventListener("error", cancel);
    onTestFinished(() => {
      events.report(false);
      window.close();
    });
    const at = (selector: string) => document.querySelector<HTMLElement>(selector)!;
    const throwing = (message: string, before?: () => void) => (): void => {
      before?.();
      throw new Error(message);
    };
    return {
      window,
      document,
      at,
      throwing,
      errors: async () => {
        await events.reported();
        await vi.advanceTimersByTimeAsync(1);
        await events.reported();
        return posted.filter((entry) => entry.kind === "error");
      },
    };
  }

  it("leaves out an error a listener on an element of Helm's roots throws; an app listener's stays", async () => {
    const d = document_();
    // Solid delegates a portaled Helm handler to the portal's mount, an element of Helm's aside;
    // the app's handlers to the app mount.
    d.at("[data-helm]").addEventListener("click", d.throwing("Helm's handler failed"));
    d.at("[data-project-application]").addEventListener(
      "click",
      d.throwing("The app's handler failed"),
    );
    d.at("#helm").click();
    d.at("#app").click();
    expect(await d.errors()).toEqual([{ kind: "error", text: "Error: The app's handler failed" }]);
  });

  it("reads the listener's own target: a delegated handler's view of the event is gone when its error is reported", async () => {
    const d = document_();
    // As Solid's delegation does: the handler sees its node as the current target until the
    // dispatcher's own `finally` drops it, before the error leaves the listener.
    d.at("[data-project-application]").addEventListener("click", (event) => {
      Object.defineProperty(event, "currentTarget", { configurable: true, value: d.at("#helm") });
      try {
        throw new Error("The app's handler failed");
      } finally {
        delete (event as { currentTarget?: unknown }).currentTarget;
      }
    });
    d.at("#app").click();
    expect(await d.errors()).toEqual([{ kind: "error", text: "Error: The app's handler failed" }]);
  });

  it("keeps an error a document or window listener throws, also in an event on Helm's elements", async () => {
    const d = document_();
    d.document.addEventListener("keydown", d.throwing("A page-wide listener failed"));
    d.at("#helm").dispatchEvent(new d.window.KeyboardEvent("keydown", { bubbles: true }));
    expect(await d.errors()).toEqual([
      { kind: "error", text: "Error: A page-wide listener failed" },
    ]);
  });

  it("keeps an error of an app listener in an event a Helm listener dispatches, and of a Helm listener after it", async () => {
    const d = document_();
    d.at("[data-project-application]").addEventListener(
      "click",
      d.throwing("The app's handler failed"),
    );
    d.at("[data-helm]").addEventListener(
      "click",
      d.throwing("Helm's handler failed", () => d.at("#app").click()),
    );
    d.at("#helm").click();
    expect(await d.errors()).toEqual([{ kind: "error", text: "Error: The app's handler failed" }]);
  });

  it("keeps an error of the app's Router following a Helm button's navigation event", async () => {
    const d = document_();
    // Helm's projection actions ask the app's Router to navigate with `host:navigate` on the
    // document; the Router's listener is the app's.
    d.document.addEventListener("host:navigate", d.throwing("The app's route failed to load"));
    d.at("[data-helm]").addEventListener("click", () => {
      d.document.dispatchEvent(
        new d.window.CustomEvent("host:navigate", { detail: { path: "/tasks" }, cancelable: true }),
      );
    });
    d.at("#helm").click();
    expect(await d.errors()).toEqual([
      { kind: "error", text: "Error: The app's route failed to load" },
    ]);
  });

  it("follows dispatch from the shell's boot: an app capture listener added before reporting runs after it", async () => {
    const d = document_((window) => {
      window.addEventListener(
        "click",
        (event) => {
          if ((event.target as Element).id === "app") throw new Error("The app's capture failed");
        },
        true,
      );
    });
    d.at("[data-helm]").addEventListener("click", () => d.at("#app").click());
    d.at("#helm").click();
    expect(await d.errors()).toEqual([{ kind: "error", text: "Error: The app's capture failed" }]);
  });

  it("keeps an error raised once Helm's event was dispatched", async () => {
    const d = document_();
    d.at("[data-helm]").addEventListener("click", () => undefined);
    d.at("#helm").click();
    d.window.dispatchEvent(
      new d.window.ErrorEvent("error", {
        error: new Error("Later"),
        message: "Uncaught Error: Later",
      }),
    );
    expect(await d.errors()).toEqual([{ kind: "error", text: "Error: Later" }]);
  });
});

describe("a ResizeObserver loop notice", () => {
  it("is left out, whoever's observer caused it; an error that says the same is reported", async () => {
    const p = page();
    p.events.report(true);
    await p.task();
    // The browser's notice carries no error object: Helm's and the app's observers look alike.
    p.thrown(undefined, "ResizeObserver loop completed with undelivered notifications.");
    p.thrown(null, "ResizeObserver loop limit exceeded");
    p.thrown(new Error("ResizeObserver loop in the app's own code"));
    await p.task();
    expect(p.entries().filter((entry) => entry.kind === "error")).toEqual([
      { kind: "error", text: "Error: ResizeObserver loop in the app's own code" },
    ]);
  });
});
