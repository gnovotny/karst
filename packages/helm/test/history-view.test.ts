// History's view outside its panel: a Send's return to the latest revision, which reloads the page
// and leaves the draft for the person to send again, and the dock's View revision (which revision a turn
// saved, its `#N`, which column shows, when a column offers it, what a click asks). A fake history
// route stands in for the service.
import type {
  BrowserHistoryRequestV1,
  BrowserHistoryStatusV1,
} from "@karst/authoring-surface/project-history-browser";
import type { ActivityTurn } from "@karst/chat/activity-model";
import type { TabStorage } from "@karst/chat/tab-storage";
import { createRoot, flush } from "solid-js";
import { describe, expect, test, vi } from "vitest";

import type { QuestionChannel } from "@karst/chat/program-question";
import {
  countHistoryView,
  historyViewsInFlight,
  RELOAD_WAIT_MS,
  type HistoryChannel,
  type HistoryCommandResult,
} from "../src/panel/history-channel";
import { revisionPages } from "../src/panel/history-undo";
import {
  backTurnKey,
  beforeSend,
  createHistoryView,
  createSavedRevisionReader,
  decodeReturnMarker,
  gatedQuestionChannel,
  heldTurnKey,
  heldViewLine,
  RETURN_MARKER_KEY,
  RETURN_MARKER_MS,
  returnedLine,
  returnFirst,
  returnReason,
  SEND_LINES,
  savedRevisionIds,
  showAppOffered,
  showAppTarget,
  turnUnderWay,
  viewingTurnKey,
  type HistoryView,
  type ReturnMarker,
  type ReturnSend,
  type SavedRevision,
  type SendGatePort,
} from "../src/panel/history-view";

const selector = (n: number) => ({
  acceptedRevisionId: `apr2_b3:${n}` as const,
  acceptedRecordId: `aprr3_b3:${n}` as const,
});
const LATEST_SELECTION = { mode: "latest", generation: 4 } as const;
const historical = (n: number) =>
  ({
    mode: "historical",
    generation: 3,
    target: selector(n),
    origin: { kind: "revision" },
  }) as const;
/**
 * A status whose latest is `#latest`, whose selection is `selection`, and whose app serves
 * `#active`: by default the selected revision.
 */
const status = (
  latest: number,
  selection: BrowserHistoryStatusV1["selection"] = LATEST_SELECTION,
  active = selection.mode === "historical" ? selection.target : selector(latest),
): BrowserHistoryStatusV1 =>
  ({
    selection,
    latest: selector(latest),
    latestSequence: latest,
    active: { selector: active, sequence: 1, versionId: "v" },
  }) as unknown as BrowserHistoryStatusV1;
const viewed = (
  selection: BrowserHistoryStatusV1["selection"],
  currentSelection?: BrowserHistoryStatusV1["selection"],
  activation: "superseded" | { kind: "active" | "held"; diagnostics?: { code: string }[] } = {
    kind: "active",
  },
): HistoryCommandResult =>
  ({
    kind: "served",
    value: {
      kind: "view",
      selection,
      ...(currentSelection === undefined ? {} : { currentSelection }),
      activation,
    },
  }) as HistoryCommandResult;
const refused = (code: string): HistoryCommandResult => ({
  kind: "refused",
  diagnostics: [
    { code, message: "History is busy.", fault: "user", repair: { id: "none", params: {} } },
  ],
});
/** History selected `#n` but holds its activation: the app still serves `#active`. */
const holding = (latest: number, n: number, active = latest): BrowserHistoryStatusV1 =>
  ({
    ...status(latest, historical(n), selector(active)),
    activation: {
      kind: "held",
      reason: "activation-failed",
      detail: "KST_DATABASE_EXECUTION_FAILED: version activation shape roster conflicts",
    },
  }) as BrowserHistoryStatusV1;
const turn = (key: string, savedRevision: string | null, live = false): ActivityTurn =>
  ({ key, savedRevision, live }) as unknown as ActivityTurn;

/** A port over `status` whose views answer `answer`; `order` records what the send did. */
function gate(
  shown: BrowserHistoryStatusV1 | null,
  answer: HistoryCommandResult = viewed(LATEST_SELECTION),
) {
  const order: string[] = [];
  const left: (ReturnMarker | null)[] = [];
  const port: SendGatePort = {
    status: () => shown,
    firstStatus: async () => shown,
    viewing: () => false,
    view: vi.fn(async (target) => {
      order.push(`view ${target.kind}`);
      return answer;
    }),
    mark: (marker) => {
      left.push(marker);
      order.push(marker === null ? "unmark" : `mark ${String(marker.chat)}`);
    },
    now: () => 1_000,
    wait: vi.fn(async (ms: number) => {
      order.push(`wait ${String(ms)}`);
    }),
    waiting: vi.fn(),
  };
  return { port, order, left };
}

const C1: ReturnSend = { chat: "c1", attachments: 0 };

describe("a send while History shows an older revision", () => {
  test("goes at once, asking nothing, while the latest shows and no view runs", async () => {
    const { port, order } = gate(status(7));
    expect(await beforeSend(port, C1)).toBeNull();
    expect(order).toEqual([]);
    expect(port.waiting).not.toHaveBeenCalled();
  });

  test("returns to the latest instead, marking the chat first, and never sends", async () => {
    const { port, order, left } = gate(status(7, historical(3)));
    const send: ReturnSend = { chat: "c1", attachments: 2, onReturn: () => order.push("keep") };
    // The reload ends this document during the wait; a test that reaches the end saw none.
    expect(await beforeSend(port, send)).toBe(SEND_LINES.noReload);
    expect(order).toEqual(["mark c1", "keep", "view latest", `wait ${String(RELOAD_WAIT_MS)}`]);
    expect(left).toEqual([{ chat: "c1", attachments: 2, at: 1_000 }]);
    expect(port.waiting).toHaveBeenCalledOnce();
  });

  test("a definite refusal says why with its code and removes the mark; a lost answer keeps it", async () => {
    const cases: [HistoryCommandResult, string, string[]][] = [
      [
        refused("KST_HISTORY_STATE_CONFLICT"),
        "Not sent: couldn't return to the latest revision (KST_HISTORY_STATE_CONFLICT).",
        ["mark c1", "view latest", "unmark"],
      ],
      [
        viewed(LATEST_SELECTION, undefined, { kind: "held", diagnostics: [{ code: "KST_X" }] }),
        "Not sent: couldn't return to the latest revision (KST_X).",
        ["mark c1", "view latest", "unmark"],
      ],
      // Another tab viewed #2 after this return: the latest is not on show.
      [
        viewed(LATEST_SELECTION, historical(2), "superseded"),
        SEND_LINES.failed,
        ["mark c1", "view latest", "unmark"],
      ],
      [{ kind: "unknown", message: "offline" }, SEND_LINES.failed, ["mark c1", "view latest"]],
      // The route decodes a view request's answer as a view; anything else is no answer to it.
      [
        { kind: "served", value: { kind: "status" } } as unknown as HistoryCommandResult,
        SEND_LINES.failed,
        ["mark c1", "view latest"],
      ],
    ];
    for (const [answer, reason, steps] of cases) {
      const { port, order } = gate(status(7, historical(3)), answer);
      expect(await beforeSend(port, C1)).toBe(reason);
      expect(order).toEqual(steps);
    }
  });

  test("the return's answer is null only when the latest was selected", () => {
    expect(returnReason(viewed(LATEST_SELECTION))).toBeNull();
    expect(returnReason(viewed(historical(3)))).toEqual({
      reason: SEND_LINES.failed,
      definite: true,
    });
  });

  test("treats a missing status as unknown: waits for the first, and stays unsent without one", async () => {
    const { port: none } = gate(null);
    expect(await beforeSend(none, C1)).toBe(SEND_LINES.noStatus);
    expect(none.view).not.toHaveBeenCalled();
    let shown: BrowserHistoryStatusV1 | null = null;
    const { port, order } = gate(null);
    const late: SendGatePort = {
      ...port,
      status: () => shown,
      firstStatus: async () => (shown = status(7)),
    };
    expect(await beforeSend(late, C1)).toBeNull();
    expect(order).toEqual([]);
    const older: SendGatePort = { ...port, firstStatus: async () => status(7, historical(3)) };
    expect(await beforeSend(older, { chat: null, attachments: 0 })).toBe(SEND_LINES.noReload);
    expect(order).toEqual(["mark null", "view latest", `wait ${String(RELOAD_WAIT_MS)}`]);
  });

  test("stays unsent while a view runs on the page, and starts no second view", async () => {
    for (const shown of [status(7), status(7, historical(3)), null]) {
      const { port, order } = gate(shown);
      expect(await beforeSend({ ...port, viewing: () => true }, C1)).toBe(SEND_LINES.switching);
      expect(order).toEqual([]);
    }
  });
});

describe("the line after the return's reload", () => {
  const MARK: ReturnMarker = { chat: "c1", attachments: 0, at: 1_000 };

  test("shows for that chat while History's first status read latest, for a short time", () => {
    expect(returnedLine(MARK, LATEST_SELECTION, "c1", 2_000)).toBe(SEND_LINES.returned);
    expect(returnedLine({ ...MARK, chat: null }, LATEST_SELECTION, null, 2_000)).toBe(
      SEND_LINES.returned,
    );
    expect(returnedLine(MARK, LATEST_SELECTION, "c2", 2_000)).toBeNull();
    expect(returnedLine(MARK, LATEST_SELECTION, null, 2_000)).toBeNull();
    expect(returnedLine(MARK, LATEST_SELECTION, "c1", 1_000 + RETURN_MARKER_MS + 1)).toBeNull();
    expect(returnedLine(MARK, LATEST_SELECTION, "c1", 999)).toBeNull();
    // An older revision still shows: History's bar says so, the composer nothing.
    expect(returnedLine(MARK, historical(3), "c1", 2_000)).toBeNull();
    expect(returnedLine(MARK, null, "c1", 2_000)).toBeNull();
    expect(returnedLine(null, LATEST_SELECTION, "c1", 2_000)).toBeNull();
  });

  test("names the attachments the reload dropped", () => {
    expect(returnedLine({ ...MARK, attachments: 1 }, LATEST_SELECTION, "c1", 2_000)).toBe(
      SEND_LINES.returnedAttachments,
    );
  });

  test("reads back what was stored, and nothing from a malformed value", () => {
    expect(decodeReturnMarker(JSON.stringify(MARK))).toEqual(MARK);
    expect(decodeReturnMarker(null)).toBeNull();
    expect(decodeReturnMarker("{")).toBeNull();
    expect(decodeReturnMarker(JSON.stringify({ chat: 3, attachments: 0, at: 1 }))).toBeNull();
    expect(decodeReturnMarker(JSON.stringify({ chat: "c1", at: 1 }))).toBeNull();
  });
});

/** A deferred answer. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

/**
 * History views over one fake tab storage, one page memory and one channel that replays its last
 * status at subscribe, as the page channel does; `emit` delivers a status.
 */
function historyView(answer: (request: BrowserHistoryRequestV1) => Promise<HistoryCommandResult>) {
  const stored = new Map<string, string>();
  const storage: TabStorage = {
    readable: () => true,
    read: (key) => stored.get(key) ?? null,
    write: (key, value) => {
      if (value === null) stored.delete(key);
      else stored.set(key, value);
    },
  };
  const listeners = new Set<(next: BrowserHistoryStatusV1) => void>();
  let last: BrowserHistoryStatusV1 | undefined;
  // The page's channel counts its view requests (`historyViewsInFlight`).
  const send = vi.fn((request: BrowserHistoryRequestV1) =>
    request.kind === "view_revision" ? countHistoryView(() => answer(request)) : answer(request),
  );
  const channel: HistoryChannel = {
    send,
    subscribe: (next) => {
      listeners.add(next);
      if (last !== undefined) next(last);
      return () => listeners.delete(next);
    },
    close: () => {},
  };
  const page = {};
  return {
    stored,
    send,
    emit: (next: BrowserHistoryStatusV1) => {
      last = next;
      for (const listener of listeners) listener(next);
    },
    create: (): { view: HistoryView; dispose: () => void } =>
      createRoot((dispose) => ({
        view: createHistoryView(channel, {
          storage,
          page,
          now: () => 2_000,
          wait: async () => {},
        }),
        dispose,
      })),
  };
}

const MARKED = JSON.stringify({ chat: "c1", attachments: 0, at: 1_500 });

describe("History's view on the page", () => {
  test("sends while one return runs join it, and the next send asks again", async () => {
    const answer = deferred<HistoryCommandResult>();
    const fake = historyView(async () => answer.promise);
    const { view, dispose } = fake.create();
    fake.emit(status(7, historical(3)));
    const first = view.beforeSend(C1);
    expect(view.beforeSend(C1)).toBe(first);
    flush();
    expect(view.returning()).toBe(true);
    expect(view.busy()).toBe(true);
    expect(decodeReturnMarker(fake.stored.get(RETURN_MARKER_KEY) ?? null)).toEqual({
      chat: "c1",
      attachments: 0,
      at: 2_000,
    });
    answer.resolve(viewed(LATEST_SELECTION));
    expect(await first).toBe(SEND_LINES.noReload);
    flush();
    expect(view.returning()).toBe(false);
    expect(fake.send).toHaveBeenCalledOnce();
    expect(await view.beforeSend(C1)).toBe(SEND_LINES.noReload);
    expect(fake.send).toHaveBeenCalledTimes(2);
    dispose();
  });

  test("a return whose view never answers ends as a lost answer, and the next send asks again", async () => {
    vi.useFakeTimers();
    try {
      const fake = historyView(() => new Promise<HistoryCommandResult>(() => {}));
      const { view, dispose } = fake.create();
      fake.emit(status(7, historical(3)));
      const first = view.beforeSend(C1);
      await vi.advanceTimersByTimeAsync(RELOAD_WAIT_MS);
      expect(await first).toBe(SEND_LINES.failed);
      flush();
      expect(view.returning()).toBe(false);
      expect(view.busy()).toBe(false);
      // The reload may still come: the marker stays.
      expect(fake.stored.has(RETURN_MARKER_KEY)).toBe(true);
      const second = view.beforeSend(C1);
      await vi.advanceTimersByTimeAsync(RELOAD_WAIT_MS);
      expect(await second).toBe(SEND_LINES.failed);
      expect(fake.send).toHaveBeenCalledTimes(2);
      dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  test("a send during a View revision stays unsent until its answer", async () => {
    const shown = deferred<HistoryCommandResult>();
    const fake = historyView(async () => shown.promise);
    const { view, dispose } = fake.create();
    fake.emit(status(7));
    const showing = view.view({ kind: "revision", selector: selector(3) });
    expect(await view.beforeSend(C1)).toBe(SEND_LINES.switching);
    shown.resolve(refused("KST_HISTORY_STATE_CONFLICT"));
    await showing;
    expect(await view.beforeSend(C1)).toBeNull();
    expect(fake.send).toHaveBeenCalledOnce();
    dispose();
  });

  test("an answer or a replay's Play takes the same return: it marks its chat and never sends", async () => {
    const fake = historyView(async () => viewed(LATEST_SELECTION));
    const { view, dispose } = fake.create();
    expect(await returnFirst(null, "c1")).toBeNull();
    fake.emit(status(7));
    expect(await returnFirst(view, "c1")).toBeNull();
    expect(fake.send).not.toHaveBeenCalled();
    fake.emit(status(7, historical(3)));
    expect(await returnFirst(view, "c1")).toBe(SEND_LINES.noReload);
    expect(fake.send).toHaveBeenCalledOnce();
    // The next document's composers of `c1` say "Back on the latest revision. Try again."
    expect(decodeReturnMarker(fake.stored.get(RETURN_MARKER_KEY) ?? null)).toEqual({
      chat: "c1",
      attachments: 0,
      at: 2_000,
    });
    dispose();
  });

  test("a question form's answers pass the gate; a reason throws for the form and asks no route", async () => {
    const calls: string[] = [];
    const route: QuestionChannel = {
      submit: async (id) => {
        calls.push(`submit ${id}`);
        return { ok: true };
      },
      skip: async (id) => void calls.push(`skip ${id}`),
      cancel: async (id) => void calls.push(`cancel ${id}`),
      fail: async (id) => void calls.push(`fail ${id}`),
    };
    let reason: string | null = SEND_LINES.switching;
    const gated = gatedQuestionChannel(route, async () => reason);
    await expect(gated.submit("q1", "m1", {})).rejects.toThrow(SEND_LINES.switching);
    await expect(gated.skip("q1", "m1")).rejects.toThrow(SEND_LINES.switching);
    await expect(gated.cancel("q1", "m1")).rejects.toThrow(SEND_LINES.switching);
    // A program's own failure report is no answer: it goes at once.
    await gated.fail("q1", "m1", {} as Parameters<QuestionChannel["fail"]>[2]);
    expect(calls).toEqual(["fail q1"]);
    reason = null;
    expect(await gated.submit("q1", "m1", {})).toEqual({ ok: true });
    await gated.skip("q1", "m1");
    await gated.cancel("q1", "m1");
    expect(calls).toEqual(["fail q1", "submit q1", "skip q1", "cancel q1"]);
  });

  test("busy follows any view on the page; one stuck past RELOAD_WAIT_MS blocks nothing", async () => {
    vi.useFakeTimers();
    try {
      const fake = historyView(async () => viewed(LATEST_SELECTION));
      const { view, dispose } = fake.create();
      fake.emit(status(7));
      flush();
      const older: SavedRevision = { selector: selector(3), sequence: 3 };
      const offered = () =>
        showAppOffered(older, { status: view.status(), busy: view.busy(), turnRunning: false });
      expect(offered()).toBe(true);
      // History's panel views through a channel of its own, and the answer never comes.
      const stuck = deferred<HistoryCommandResult>();
      const panelView = countHistoryView(() => stuck.promise);
      flush();
      expect(view.busy()).toBe(true);
      expect(offered()).toBe(false);
      expect(await view.beforeSend(C1)).toBe(SEND_LINES.switching);
      vi.advanceTimersByTime(RELOAD_WAIT_MS - 1);
      flush();
      expect(view.busy()).toBe(true);
      vi.advanceTimersByTime(1);
      flush();
      expect(historyViewsInFlight()).toBe(0);
      expect(view.busy()).toBe(false);
      expect(offered()).toBe(true);
      expect(await view.beforeSend(C1)).toBeNull();
      // Its promise may still settle.
      stuck.resolve(viewed(LATEST_SELECTION));
      await panelView;
      dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  test("the next document removes the marker at its first status; every composer of the chat says so until it is used", () => {
    const fake = historyView(async () => viewed(LATEST_SELECTION));
    fake.stored.set(RETURN_MARKER_KEY, MARKED);
    const { view, dispose } = fake.create();
    expect(view.returned("c1")).toBeNull();
    fake.emit(status(7));
    expect(fake.stored.has(RETURN_MARKER_KEY)).toBe(false);
    expect(view.returned("c1")).toBe(SEND_LINES.returned);
    expect(view.returned("c1")).toBe(SEND_LINES.returned);
    expect(view.returned("c2")).toBeNull();
    // Another chat's send or Dismiss leaves it; this chat's uses it up for every later composer.
    view.returnedDone("c2");
    expect(view.returned("c1")).toBe(SEND_LINES.returned);
    view.returnedDone("c1");
    expect(view.returned("c1")).toBeNull();
    dispose();
  });

  test("a panel that mounts after another one's first status shows the line too", () => {
    const fake = historyView(async () => viewed(LATEST_SELECTION));
    fake.stored.set(RETURN_MARKER_KEY, MARKED);
    const standalone = fake.create();
    fake.emit(status(7));
    expect(fake.stored.has(RETURN_MARKER_KEY)).toBe(false);
    // The embedded panel, after the reload's server render: storage no longer holds the marker.
    const embedded = fake.create();
    expect(embedded.view.returned("c1")).toBe(SEND_LINES.returned);
    embedded.view.returnedDone("c1");
    expect(standalone.view.returned("c1")).toBeNull();
    standalone.dispose();
    embedded.dispose();
  });

  test("a first status that reads an older revision shows no line, and still removes the marker", () => {
    const fake = historyView(async () => viewed(LATEST_SELECTION));
    fake.stored.set(RETURN_MARKER_KEY, MARKED);
    const { view, dispose } = fake.create();
    fake.emit(status(7, historical(3)));
    expect(fake.stored.has(RETURN_MARKER_KEY)).toBe(false);
    expect(view.returned("c1")).toBeNull();
    // A later status that reads latest does not bring it back.
    fake.emit(status(7));
    expect(view.returned("c1")).toBeNull();
    dispose();
  });
});

describe("when a column offers View revision", () => {
  const older: SavedRevision = { selector: selector(3), sequence: 3 };
  const idle = { status: status(7), busy: false, turnRunning: false };

  test("offers it for a saved revision while nothing runs", () => {
    expect(showAppOffered(older, idle)).toBe(true);
    expect(showAppOffered(undefined, idle)).toBe(false);
  });

  test("not while a turn is under way, a view runs, or before History's first status", () => {
    expect(showAppOffered(older, { ...idle, turnRunning: true })).toBe(false);
    expect(showAppOffered(older, { ...idle, busy: true })).toBe(false);
    expect(showAppOffered(older, { ...idle, status: null })).toBe(false);
  });

  test("a turn is under way from the Send to its end, Pi's start and a retry's gap included", () => {
    const done = [turn("a", "apr2_b3:3")];
    expect(turnUnderWay(done, 0, "idle")).toBe(false);
    expect(turnUnderWay(done, 0, "ended")).toBe(false);
    // Sent, not in the log yet: before `agent_start`.
    expect(turnUnderWay(done, 1, "idle")).toBe(true);
    expect(turnUnderWay(done, 0, "starting")).toBe(true);
    // Between a failed settle and `auto_retry_start` Pi still runs.
    expect(turnUnderWay(done, 0, "running")).toBe(true);
    expect(turnUnderWay([...done, turn("b", null, true)], 0, "idle")).toBe(true);
  });
});

describe("the saved revisions' reader", () => {
  test("a read that throws fails alone: the next read still runs", async () => {
    let calls = 0;
    const reader = createSavedRevisionReader(async () => {
      calls += 1;
      if (calls === 1) throw new Error("boom");
      return {
        observationVersion: 1,
        order: "newest-first",
        entries: [{ sequence: 1, annotation: { accepted: selector(1) } }],
        nextCursor: null,
      } as unknown as Awaited<ReturnType<Parameters<typeof createSavedRevisionReader>[0]>>;
    });
    await expect(reader.read(["apr2_b3:1"], null)).rejects.toThrow("boom");
    expect([...(await reader.read(["apr2_b3:1"], null)).keys()]).toEqual(["apr2_b3:1"]);
  });
});

describe("View revision on a turn's revision", () => {
  test("names the revisions finished turns saved, each once, not a running turn's", () => {
    expect(
      savedRevisionIds([
        turn("a", "apr2_b3:1"),
        turn("b", null),
        turn("c", "apr2_b3:1"),
        turn("d", "apr2_b3:3"),
        turn("e", "apr2_b3:4", true),
      ]),
    ).toEqual(["apr2_b3:1", "apr2_b3:3"]);
  });

  /**
   * Serves revisions `newest()`..1, newest first, in pages of two; a page in `fail` is unreadable,
   * and from page `change` on the list has another observation version.
   */
  const pages = (newest: () => number, options: { fail?: Set<number>; change?: number } = {}) => {
    let page = 0;
    return vi.fn(async (request: BrowserHistoryRequestV1) => {
      page += 1;
      if (options.fail?.has(page)) return { kind: "unknown", message: "offline" } as const;
      const query = request.kind === "read_history" ? request.query : null;
      const cursor = query?.kind === "revisions" ? query.cursor : undefined;
      const before = cursor?.beforeSequence ?? newest() + 1;
      const entries = Array.from({ length: Math.min(2, before - 1) }, (_, index) => ({
        sequence: before - 1 - index,
        annotation: { accepted: selector(before - 1 - index) },
      }));
      const last = entries.at(-1)!.sequence;
      const observationVersion = options.change !== undefined && page >= options.change ? 2 : 1;
      return {
        kind: "served",
        value: {
          kind: "revisions",
          page: {
            observationVersion,
            order: "newest-first",
            entries,
            nextCursor: last > 1 ? { observationVersion, beforeSequence: last } : null,
          },
        },
      } as unknown as HistoryCommandResult;
    });
  };

  test("reads History's list until it names every revision: its selector and #N", async () => {
    const send = pages(() => 9);
    const found = await createSavedRevisionReader(revisionPages(send)).read(
      ["apr2_b3:6", "apr2_b3:8"],
      "apr2_b3:9",
    );
    expect([...found]).toEqual([
      ["apr2_b3:6", { selector: selector(6), sequence: 6 }],
      ["apr2_b3:8", { selector: selector(8), sequence: 8 }],
    ]);
    expect(send).toHaveBeenCalledTimes(2);
  });

  test("keeps what it found and searches only for revisions not found yet", async () => {
    let newest = 9;
    const send = pages(() => newest);
    const reader = createSavedRevisionReader(revisionPages(send));
    await reader.read(["apr2_b3:6"], "apr2_b3:9");
    expect(send).toHaveBeenCalledTimes(2);
    // A turn saves #10: one page finds it, and #6 is not read again.
    newest = 10;
    const found = await reader.read(["apr2_b3:6", "apr2_b3:10"], "apr2_b3:10");
    expect([...found.keys()]).toEqual(["apr2_b3:6", "apr2_b3:10"]);
    expect(send).toHaveBeenCalledTimes(3);
    // Nothing new: nothing is read.
    await reader.read(["apr2_b3:6", "apr2_b3:10"], "apr2_b3:10");
    expect(send).toHaveBeenCalledTimes(3);
  });

  test("reads nothing for no revision; one History does not list is searched again only after a save", async () => {
    const none = pages(() => 9);
    expect((await createSavedRevisionReader(revisionPages(none)).read([], null)).size).toBe(0);
    expect(none).not.toHaveBeenCalled();
    const send = pages(() => 3);
    const reader = createSavedRevisionReader(revisionPages(send));
    const found = await reader.read(["apr2_b3:2", "apr2_b3:77"], "apr2_b3:3");
    expect([...found.keys()]).toEqual(["apr2_b3:2"]);
    expect(send).toHaveBeenCalledTimes(2);
    await reader.read(["apr2_b3:2", "apr2_b3:77"], "apr2_b3:3");
    expect(send).toHaveBeenCalledTimes(2);
    await reader.read(["apr2_b3:2", "apr2_b3:77"], "apr2_b3:4");
    expect(send).toHaveBeenCalledTimes(4);
  });

  test("keeps the pages read before a failure or a change of the list, and retries the rest", async () => {
    const changed = pages(() => 9, { change: 2 });
    const reader = createSavedRevisionReader(revisionPages(changed));
    const first = await reader.read(["apr2_b3:9", "apr2_b3:5"], "apr2_b3:9");
    expect([...first.keys()]).toEqual(["apr2_b3:9"]);
    // The next read searches #5 alone, from the newest page, and finds it.
    const next = await reader.read(["apr2_b3:9", "apr2_b3:5"], "apr2_b3:9");
    expect([...next.keys()]).toEqual(["apr2_b3:9", "apr2_b3:5"]);

    const failing = pages(() => 9, { fail: new Set([2]) });
    const retried = createSavedRevisionReader(revisionPages(failing));
    expect([...(await retried.read(["apr2_b3:5"], "apr2_b3:9")).keys()]).toEqual([]);
    expect([...(await retried.read(["apr2_b3:5"], "apr2_b3:9")).keys()]).toEqual(["apr2_b3:5"]);
  });

  test("marks the last finished turn that saved the revision on show", () => {
    const turns = [turn("a", "apr2_b3:3"), turn("b", "apr2_b3:5"), turn("c", "apr2_b3:5", true)];
    expect(viewingTurnKey(turns, status(7, historical(5)))).toBe("b");
    expect(viewingTurnKey(turns, status(7))).toBeNull();
    expect(viewingTurnKey(turns, status(7, historical(4)))).toBeNull();
    expect(viewingTurnKey(turns, null)).toBeNull();
  });

  test("a revision History holds keeps View revision with its line, and a Send still returns", async () => {
    const turns = [turn("a", "apr2_b3:3"), turn("b", "apr2_b3:5"), turn("c", "apr2_b3:5", true)];
    // The app still serves the latest, which no turn here saved: no column offers Back to latest.
    expect(viewingTurnKey(turns, holding(7, 5))).toBeNull();
    expect(heldTurnKey(turns, holding(7, 5))).toBe("b");
    expect(heldTurnKey(turns, status(7, historical(5)))).toBeNull();
    expect(heldTurnKey(turns, status(7))).toBeNull();
    const saved: SavedRevision = { selector: selector(5), sequence: 5 };
    expect(showAppTarget(saved, holding(7, 5))).toEqual({
      kind: "revision",
      selector: selector(5),
    });
    expect(showAppOffered(saved, { status: holding(7, 5), busy: false, turnRunning: false })).toBe(
      true,
    );
    // History is still in historical mode: the latest's column offers Back to latest.
    const newest: SavedRevision = { selector: selector(7), sequence: 7 };
    expect(showAppTarget(newest, holding(7, 5))).toEqual({ kind: "latest" });
    expect(viewingTurnKey([...turns, turn("d", "apr2_b3:7")], holding(7, 5))).toBe("d");
    expect(heldViewLine("#5")).toBe("Couldn't show #5.");
    // History's selection is still the older revision: a Send returns to the latest.
    expect(await beforeSend(gate(holding(7, 5)).port, C1)).toBe(SEND_LINES.noReload);
  });

  test("a view held after another revision showed: the served one's column offers Back to latest", () => {
    // #3 shows; View revision on #2 is held, and the app keeps serving #3.
    const turns = [turn("a", "apr2_b3:2"), turn("b", "apr2_b3:3"), turn("c", "apr2_b3:7")];
    const shown = holding(7, 2, 3);
    expect(viewingTurnKey(turns, shown)).toBe("b");
    expect(heldTurnKey(turns, shown)).toBe("a");
    const saved = (n: number): SavedRevision => ({ selector: selector(n), sequence: n });
    expect(showAppTarget(saved(3), shown)).toEqual({ kind: "latest" });
    expect(showAppTarget(saved(2), shown)).toEqual({ kind: "revision", selector: selector(2) });
    expect(showAppTarget(saved(7), shown)).toEqual({ kind: "latest" });
    expect(backTurnKey(turns, shown)).toBe("b");
    // No turn here saved #3: the latest's column offers Back to latest, its chip not marked on show.
    expect(viewingTurnKey([turns[0]!, turns[2]!], shown)).toBeNull();
    expect(backTurnKey([turns[0]!, turns[2]!], shown)).toBe("c");
    expect(backTurnKey(turns, status(7))).toBeNull();
  });

  test("asks for the revision, or the latest when it is the latest; nothing while it shows", () => {
    const older: SavedRevision = { selector: selector(3), sequence: 3 };
    const newest: SavedRevision = { selector: selector(7), sequence: 7 };
    expect(showAppTarget(older, status(7))).toEqual({ kind: "revision", selector: selector(3) });
    expect(showAppTarget(older, status(7, historical(5)))).toEqual({
      kind: "revision",
      selector: selector(3),
    });
    expect(showAppTarget(newest, status(7))).toBeNull();
    expect(showAppTarget(newest, status(7, historical(3)))).toEqual({ kind: "latest" });
  });

  test("a revision only Karst's updates follow counts as the latest", async () => {
    // #10 an agent's, #11 and #12 Karst's own updates: the app shows #10's work.
    const origins: Record<number, string> = { 12: "library", 11: "karst", 10: "agent", 9: "karst" };
    const page = (newest: number) =>
      vi.fn(
        async () =>
          ({
            kind: "served",
            value: {
              kind: "revisions",
              page: {
                observationVersion: 1,
                order: "newest-first",
                entries: [newest, newest - 1, newest - 2, newest - 3].map((sequence) => ({
                  sequence,
                  annotation: { accepted: selector(sequence), origin: origins[sequence] },
                })),
                nextCursor: null,
              },
            },
          }) as unknown as HistoryCommandResult,
      );
    const send = page(12);
    const reader = createSavedRevisionReader(revisionPages(send));
    expect(await reader.current("apr2_b3:12")).toBe("apr2_b3:10");
    // Once per latest: the same latest reads nothing.
    expect(await reader.current("apr2_b3:12")).toBe("apr2_b3:10");
    expect(send).toHaveBeenCalledTimes(1);
    // A page that does not start at the latest (it moved meanwhile) keeps the latest.
    expect(await reader.current("apr2_b3:13")).toBe("apr2_b3:13");
    expect(await reader.current(null)).toBeNull();

    const saved = (n: number): SavedRevision => ({ selector: selector(n), sequence: n });
    expect(showAppTarget(saved(10), status(12), "apr2_b3:10")).toBeNull();
    expect(
      showAppOffered(saved(10), {
        status: status(12),
        busy: false,
        turnRunning: false,
        current: "apr2_b3:10",
      }),
    ).toBe(false);
    expect(showAppTarget(saved(8), status(12), "apr2_b3:10")).toEqual({
      kind: "revision",
      selector: selector(8),
    });
    // In historical mode its column goes back to the latest and offers Back to latest.
    expect(showAppTarget(saved(10), status(12, historical(8)), "apr2_b3:10")).toEqual({
      kind: "latest",
    });
    const turns = [turn("a", "apr2_b3:8"), turn("b", "apr2_b3:10")];
    expect(backTurnKey(turns, holding(12, 5), "apr2_b3:10")).toBe("b");
  });

  test("offers nothing before History's first status: what shows is not known", () => {
    expect(showAppTarget({ selector: selector(3), sequence: 3 }, null)).toBeNull();
    expect(showAppTarget({ selector: selector(7), sequence: 7 }, null)).toBeNull();
  });
});
