// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest";
import type { BrowserHistoryStatusV1 } from "@karst/authoring-surface/project-history-browser";
import { createConversationsChannel, type ConversationsChannel } from "@karst/chat/binding";
import { createHistoryChannel } from "../src/panel";
import {
  historyViewsInFlight,
  RELOAD_WAIT_MS,
  watchHistoryViews,
} from "../src/panel/history-channel";
import {
  FakeFeed,
  assistantStart,
  fakeHelmServer,
  userMessage,
} from "../../chat/test/helpers/fake-helm-server";

const CLIENT = "pbc1_0123456789abcdef0123456789abcdef";

let channel: ConversationsChannel | undefined;

afterEach(() => {
  vi.restoreAllMocks();
  channel?.close();
  channel = undefined;
});

function open(server = fakeHelmServer()) {
  channel = createConversationsChannel({
    fetch: server.fetch,
    clientId: () => CLIENT,
    retry: { initialMs: 1, maxMs: 4 },
  });
  channel.connect();
  return { server, channel };
}

describe("history channel", () => {
  test("a server failure leaves a mutating outcome unknown, even with a refusal-shaped body", async () => {
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ revision: 2, outcome: "refused", diagnostics: [] }), {
          status: 500,
        }),
    );
    const channel = createHistoryChannel({ fetch, clientId: () => "pbc1_test" });
    const result = await channel.send({
      kind: "update_history",
      operationId: "op-1",
      operation: { kind: "set-default-milestone", milestoneId: null },
    });
    expect(result.kind).toBe("unknown");
    expect(fetch).toHaveBeenCalledOnce();
    channel.close();
  });

  test("counts the page's view requests in flight until each is answered", async () => {
    let answer!: (response: Response) => void;
    const fetch = vi.fn(() => new Promise<Response>((resolve) => (answer = resolve)));
    // History's panel holds a channel of its own; the count is the page's (a `Symbol.for` global).
    const panel = createHistoryChannel({ fetch, clientId: () => "pbc1_test" });
    const before = historyViewsInFlight();
    const viewing = panel.send({
      kind: "view_revision",
      operationId: "op-1",
      target: { kind: "latest" },
    });
    expect(historyViewsInFlight()).toBe(before + 1);
    answer(new Response("{}", { status: 500 }));
    expect((await viewing).kind).toBe("unknown");
    expect(historyViewsInFlight()).toBe(before);
  });

  test("a view request past RELOAD_WAIT_MS stops counting, and watchers hear each change", async () => {
    vi.useFakeTimers();
    try {
      let answer!: (response: Response) => void;
      const fetch = vi.fn(() => new Promise<Response>((resolve) => (answer = resolve)));
      const panel = createHistoryChannel({ fetch, clientId: () => "pbc1_test" });
      const heard: number[] = [];
      const unwatch = watchHistoryViews(() => heard.push(historyViewsInFlight()));
      const viewing = panel.send({
        kind: "view_revision",
        operationId: "op-1",
        target: { kind: "latest" },
      });
      expect(heard).toEqual([1]);
      vi.advanceTimersByTime(RELOAD_WAIT_MS - 1);
      expect(historyViewsInFlight()).toBe(1);
      // The expiry marks the request itself, whatever the clock reads by then.
      vi.setSystemTime(Date.now() - 60_000);
      vi.advanceTimersByTime(1);
      expect(heard).toEqual([1, 0]);
      // Its answer still settles it.
      answer(new Response("{}", { status: 500 }));
      expect((await viewing).kind).toBe("unknown");
      expect(heard).toEqual([1, 0, 0]);
      unwatch();
    } finally {
      vi.useRealTimers();
    }
  });

  test("history frames reach history listeners without changing conversation state or cursors", async () => {
    const { server, channel } = open();
    const view = channel.subscribe("c1");
    await vi.waitFor(() => expect(server.streams).toHaveLength(1));
    const feed = new FakeFeed();
    feed.event(userMessage("hello"));
    server.stream().push(feed.snapshot());
    await vi.waitFor(() => expect(view.cursor()).toEqual({ incarnation: "inc1", seq: 1 }));
    const before = view.state();
    const status = (generation: number): BrowserHistoryStatusV1 => ({
      incarnation: "service-1",
      latest: null,
      latestSequence: null,
      shortLength: 7,
      selection: { mode: "latest", generation },
      activation: null,
      active: null,
      served: null,
      agentEditing: false,
      untouchedStarter: null,
      starterContent: false,
    });
    const received: number[] = [];
    // The history channel subscribes through the page channel's history source.
    const history = createHistoryChannel({
      fetch: server.fetch,
      clientId: () => CLIENT,
      status: { subscribe: (listener) => channel.subscribeHistory(listener) },
    });
    const unsubscribe = history.subscribe((next) => received.push(next.selection.generation));
    server
      .stream()
      .push(
        `event: history\ndata: ${JSON.stringify({ revision: 2, kind: "status", status: status(0) })}\n\n`,
      );
    await vi.waitFor(() => expect(received).toEqual([0]));
    expect(view.state()).toBe(before);
    expect(view.cursor()).toEqual({ incarnation: "inc1", seq: 1 });
    // A later listener receives the latest status at once.
    const late: number[] = [];
    channel.subscribeHistory((next) => late.push(next.selection.generation));
    expect(late).toEqual([0]);
    // Conversation records keep their sequence across the interleaved history frame.
    server.stream().push(feed.event(assistantStart()));
    await vi.waitFor(() => expect(view.cursor()?.seq).toBe(2));
    expect(view.state()).toEqual(feed.state);
    unsubscribe();
    history.close();
    server
      .stream()
      .push(
        `event: history\ndata: ${JSON.stringify({ revision: 2, kind: "status", status: status(1) })}\n\n`,
      );
    await vi.waitFor(() => expect(late).toEqual([0, 1]));
    expect(received).toEqual([0]);
    expect(server.streams).toHaveLength(1);
  });
});
