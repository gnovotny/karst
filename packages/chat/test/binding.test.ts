// @vitest-environment jsdom
import { createEffect, createRoot } from "solid-js";
import { afterEach, describe, expect, test, vi } from "vitest";

import { APP_HOLD_LINGER_MS } from "../src/app-executor";
import {
  HELM_CLIENT_ATTRIBUTE,
  createConversationsChannel,
  helmPageChannel,
  readHelmClientId,
  setHelmPageChannel,
  type ConversationsChannel,
} from "../src/binding";
import { PAGE_PORT, PAGE_STREAM_FETCH, resumeHelmPageChannel } from "../src/page-channel";
import { karstKeysChanged, SETTINGS_CHANGED_EVENT } from "../src/settings-events";
import { encodeHelmConversationSseFrameV1 } from "../src/protocol";
import { createSnapshotSignal } from "../src/snapshot-signal";
import { readHelmSse } from "../src/sse";
import {
  FakeFeed,
  assistantStart,
  fakeHelmServer,
  textDelta,
  userMessage,
} from "./helpers/fake-helm-server";

const CLIENT = "pbc1_0123456789abcdef0123456789abcdef";

let channel: ConversationsChannel | undefined;

afterEach(() => {
  vi.restoreAllMocks();
  channel?.close();
  channel = undefined;
  document.documentElement.removeAttribute(HELM_CLIENT_ATTRIBUTE);
  document.body.replaceChildren();
});

function open(server = fakeHelmServer(), clientId: () => string | null = () => CLIENT) {
  channel = createConversationsChannel({
    fetch: server.fetch,
    clientId,
    retry: { initialMs: 1, maxMs: 4 },
  });
  channel.connect();
  return { server, channel };
}

describe("conversations channel", () => {
  test("requests the event stream with the client header, subscribes, and applies snapshot then events", async () => {
    const { server, channel } = open();
    const view = channel.subscribe("c1");
    await vi.waitFor(() => expect(server.streams).toHaveLength(1));
    const stream = server.stream();
    expect(stream.headers.get("accept")).toBe("text/event-stream");
    expect(stream.headers.get("x-karst-project-client")).toBe(CLIENT);
    expect(stream.headers.get("x-karst-conversation-cursors")).toBeNull();
    await vi.waitFor(() =>
      expect(server.subscriptions.map((entry) => entry.request)).toEqual([
        { subscribe: [{ conversationId: "c1" }] },
      ]),
    );
    expect(server.subscriptions[0]?.headers.get("x-karst-project-client")).toBe(CLIENT);
    expect(view.state()).toBeNull();

    const feed = new FakeFeed();
    feed.event(userMessage("hello"));
    stream.push(feed.snapshot());
    stream.push(": heartbeat\n\n");
    stream.push(feed.event(assistantStart()));
    stream.push(feed.event(textDelta("Hi")));
    await vi.waitFor(() => expect(view.cursor()).toEqual({ incarnation: "inc1", seq: 3 }));
    expect(view.state()).toEqual(feed.state);
    expect(channel.link().link).toBe("open");
  });

  test("the records one read delivers are rendered in one flush, each still delivered", async () => {
    // BUGS #6621: a page behind a fast stream rendered every streamed delta in its own flush.
    const { server, channel } = open();
    const view = channel.subscribe("c1");
    await vi.waitFor(() => expect(server.subscribed()).toEqual(["c1"]));
    const stream = server.stream();
    const feed = new FakeFeed();
    stream.push(feed.snapshot());
    await vi.waitFor(() => expect(view.cursor()?.seq).toBe(0));
    const [state, setState] = createSnapshotSignal(view.state());
    const delivered: (number | undefined)[] = [];
    view.onChange(() => {
      delivered.push(view.cursor()?.seq);
      setState(view.state());
    });
    const rendered: number[] = [];
    const dispose = createRoot((dispose) => {
      createEffect(state, (value) => {
        rendered.push(value?.messages.length ?? -1);
      });
      return dispose;
    });
    await vi.waitFor(() => expect(rendered).toHaveLength(1));
    // One read: three records.
    stream.push(
      [assistantStart(), textDelta("a"), textDelta("b")]
        .map((event) => encodeHelmConversationSseFrameV1(feed.event(event)))
        .join(""),
    );
    await vi.waitFor(() => expect(view.cursor()?.seq).toBe(3));
    await vi.waitFor(() => expect(rendered).toHaveLength(2));
    expect(delivered).toEqual([1, 2, 3]);
    // Three reads: three flushes.
    for (const delta of ["c", "d", "e"]) stream.push(feed.event(textDelta(delta)));
    await vi.waitFor(() => expect(rendered).toHaveLength(5));
    expect(delivered).toEqual([1, 2, 3, 4, 5, 6]);
    expect(view.state()).toEqual(feed.state);
    dispose();
  });

  test("an events request goes through the page stream fetch; a subscribe keeps the channel's fetch", async () => {
    const page = globalThis as { [PAGE_STREAM_FETCH]?: unknown };
    const streams = fakeHelmServer();
    page[PAGE_STREAM_FETCH] = streams.fetch;
    try {
      const { server, channel } = open();
      const view = channel.subscribe("c1");
      await vi.waitFor(() => expect(streams.streams).toHaveLength(1));
      await vi.waitFor(() => expect(server.subscribed()).toEqual(["c1"]));
      expect(server.streams).toHaveLength(0);
      expect(streams.subscriptions).toHaveLength(0);
      streams.stream().push(new FakeFeed().snapshot());
      await vi.waitFor(() => expect(view.cursor()?.seq).toBe(0));
    } finally {
      delete page[PAGE_STREAM_FETCH];
    }
  });

  test("a turn's Karst key switch announces a settings change that names the keys", async () => {
    const { server, channel } = open();
    const view = channel.subscribe("c1");
    await vi.waitFor(() => expect(server.streams).toHaveLength(1));
    const announced: unknown[] = [];
    const listen = (event: Event): void => {
      announced.push((event as CustomEvent).detail);
    };
    document.addEventListener(SETTINGS_CHANGED_EVENT, listen);
    try {
      const feed = new FakeFeed();
      server.stream().push(feed.snapshot());
      server.stream().push(feed.action({ type: "karst-key-switch", phase: "switching" }));
      await vi.waitFor(() => expect(view.state()?.connection).toBe("running"));
      expect(announced).toEqual([]);
      server.stream().push(feed.action({ type: "karst-key-switch", phase: "switched" }));
      await vi.waitFor(() => expect(announced).toHaveLength(1));
      expect(
        karstKeysChanged(new CustomEvent(SETTINGS_CHANGED_EVENT, { detail: announced[0] })),
      ).toBe(true);
      expect(karstKeysChanged(new CustomEvent(SETTINGS_CHANGED_EVENT))).toBe(false);
      server.stream().push(feed.action({ type: "karst-key-switch", phase: "ended" }));
      await vi.waitFor(() => expect(view.state()?.connection).toBe("idle"));
    } finally {
      document.removeEventListener(SETTINGS_CHANGED_EVENT, listen);
    }
  });

  test("one stream carries two subscribed conversations, each with its own sequence", async () => {
    const { server, channel } = open();
    const a = channel.subscribe("a");
    const b = channel.subscribe("b");
    await vi.waitFor(() => expect(server.subscribed()).toEqual(["a", "b"]));
    await vi.waitFor(() => expect(server.streams).toHaveLength(1));
    const feedA = new FakeFeed("a");
    const feedB = new FakeFeed("b", "inc9");
    feedB.event(userMessage("earlier in b"));
    server.stream().push(feedA.snapshot());
    server.stream().push(feedB.snapshot());
    server.stream().push(feedA.event(userMessage("for a")));
    server.stream().push(feedB.event(assistantStart()));
    server.stream().push(feedA.event(assistantStart()));
    await vi.waitFor(() => expect(a.cursor()).toEqual({ incarnation: "inc1", seq: 2 }));
    await vi.waitFor(() => expect(b.cursor()).toEqual({ incarnation: "inc9", seq: 2 }));
    expect(a.state()).toEqual(feedA.state);
    expect(b.state()).toEqual(feedB.state);
    expect(server.streams).toHaveLength(1);
  });

  test("a reconnect names the complete set in the cursors header and posts no subscriptions", async () => {
    const server = fakeHelmServer();
    let clientId: string | null = CLIENT;
    const { channel } = open(server, () => clientId);
    const a = channel.subscribe("a");
    const b = channel.subscribe("b");
    await vi.waitFor(() => expect(server.subscribed()).toEqual(["a", "b"]));
    const feedA = new FakeFeed("a");
    const feedB = new FakeFeed("b", "inc2");
    server.stream().push(feedA.snapshot());
    server.stream().push(feedB.snapshot());
    server.stream().push(feedA.event(userMessage("one")));
    await vi.waitFor(() => expect(a.cursor()?.seq).toBe(1));
    await vi.waitFor(() => expect(b.cursor()?.seq).toBe(0));
    const before = server.subscriptions.length;
    // Hold the reconnect while the set changes: b is released, c is added and has no cursor yet.
    clientId = null;
    server.stream().end();
    await vi.waitFor(() =>
      expect(channel.link().linkFailure).toBe("the page carries no project client id"),
    );
    b.release();
    const c = channel.subscribe("c");
    clientId = CLIENT;
    await vi.waitFor(() => expect(server.streams).toHaveLength(2));
    expect(server.stream().headers.get("x-karst-conversation-cursors")).toBe("a=inc1.1,c=");
    expect(server.subscribed()).toEqual(["a", "c"]);
    server.stream().push(feedA.event(userMessage("two", 2)));
    server.stream().push(new FakeFeed("c").snapshot());
    await vi.waitFor(() => expect(a.cursor()?.seq).toBe(2));
    await vi.waitFor(() => expect(c.cursor()?.seq).toBe(0));
    expect(a.state()).toEqual(feedA.state);
    expect(server.subscriptions).toHaveLength(before);
  });

  test("a repeated seq after a snapshot is a protocol error that requests a fresh snapshot", async () => {
    const { server, channel } = open();
    const view = channel.subscribe("a");
    await vi.waitFor(() => expect(server.subscribed()).toEqual(["a"]));
    const feed = new FakeFeed("a");
    server.stream().push(feed.snapshot());
    const repeated = feed.event(userMessage("one"));
    server.stream().push(repeated);
    await vi.waitFor(() => expect(view.cursor()?.seq).toBe(1));
    const before = server.subscriptions.length;
    server.stream().push(repeated);
    await vi.waitFor(() =>
      expect(view.failure()).toMatchObject({
        kind: "transport",
        command: "subscribe",
        message: "conversation record inc1.1 repeats inc1.1",
      }),
    );
    expect(view.cursor()).toBeNull();
    await vi.waitFor(() =>
      expect(server.subscriptions.slice(before).map((entry) => entry.request)).toEqual([
        { subscribe: [{ conversationId: "a" }] },
      ]),
    );
    server.stream().push(feed.snapshot());
    await vi.waitFor(() => expect(view.failure()).toBeNull());
    expect(view.state()).toEqual(feed.state);
  });

  test("a silent stream counts as dead and reconnects from its cursors", async () => {
    const server = fakeHelmServer();
    channel = createConversationsChannel({
      fetch: server.fetch,
      clientId: () => CLIENT,
      retry: { initialMs: 1, maxMs: 4 },
      idleTimeoutMs: 40,
    });
    channel.connect();
    const view = channel.subscribe("c1");
    await vi.waitFor(() => expect(server.streams).toHaveLength(1));
    server.stream().push(new FakeFeed().snapshot());
    await vi.waitFor(() => expect(view.cursor()?.seq).toBe(0));
    await vi.waitFor(() => expect(server.streams).toHaveLength(2));
    expect(server.streams[0]!.aborted).toBe(true);
    expect(server.stream().headers.get("x-karst-conversation-cursors")).toBe("c1=inc1.0");
    expect(channel.link().linkFailure).toBe("helm SSE stream was silent for 40 ms");
  });

  test("a record that does not follow its cursor resubscribes that conversation for a fresh snapshot", async () => {
    const { server, channel } = open();
    const a = channel.subscribe("a");
    const b = channel.subscribe("b");
    await vi.waitFor(() => expect(server.streams).toHaveLength(1));
    const feedA = new FakeFeed("a");
    const feedB = new FakeFeed("b");
    server.stream().push(feedA.snapshot());
    server.stream().push(feedB.snapshot());
    await vi.waitFor(() => expect(b.cursor()?.seq).toBe(0));
    feedA.event(userMessage("skipped"));
    server.stream().push(feedA.event(userMessage("gap", 2)));
    await vi.waitFor(() =>
      expect(a.failure()).toMatchObject({
        kind: "transport",
        command: "subscribe",
        message: expect.stringMatching(/does not follow/),
      }),
    );
    expect(a.cursor()).toBeNull();
    await vi.waitFor(() =>
      expect(server.subscriptions.at(-1)?.request).toEqual({
        subscribe: [{ conversationId: "a" }],
      }),
    );
    // Records before the requested snapshot are not applied; the other conversation continues.
    server.stream().push(feedA.event(userMessage("still waiting", 3)));
    server.stream().push(feedB.event(userMessage("for b")));
    await vi.waitFor(() => expect(b.state()).toEqual(feedB.state));
    expect(a.cursor()).toBeNull();
    server.stream().push(feedA.snapshot());
    await vi.waitFor(() => expect(a.state()).toEqual(feedA.state));
    expect(a.failure()).toBeNull();
    expect(server.streams).toHaveLength(1);
  });

  test("references are counted per conversation; the last release unsubscribes and later records are ignored", async () => {
    const { server, channel } = open();
    const first = channel.subscribe("c1");
    const second = channel.subscribe("c1");
    const changes: string[] = [];
    first.onChange(() => changes.push("first"));
    second.onChange(() => changes.push("second"));
    await vi.waitFor(() => expect(server.streams).toHaveLength(1));
    await vi.waitFor(() => expect(server.subscriptions).toHaveLength(1));
    const feed = new FakeFeed();
    server.stream().push(feed.snapshot());
    await vi.waitFor(() => expect(changes).toEqual(["first", "second"]));
    first.release();
    first.release();
    server.stream().push(feed.event(userMessage("still held")));
    await vi.waitFor(() => expect(second.state()).toEqual(feed.state));
    expect(changes).toEqual(["first", "second", "second"]);
    expect(server.subscriptions).toHaveLength(1);
    second.release();
    await vi.waitFor(() =>
      expect(server.subscriptions.at(-1)?.request).toEqual({ unsubscribe: ["c1"] }),
    );
    expect(server.subscribed()).toEqual([]);
    server.stream().push(feed.event(userMessage("after release", 2)));
    const again = channel.subscribe("c1");
    await vi.waitFor(() => expect(server.subscribed()).toEqual(["c1"]));
    expect(again.state()).toBeNull();
  });

  test("forget unsubscribes a created conversation no view holds, and leaves a held one alone", async () => {
    const { server, channel } = open();
    await vi.waitFor(() => expect(channel.link().link).toBe("open"));
    const held = channel.subscribe("held");
    await vi.waitFor(() => expect(server.subscribed()).toEqual(["held"]));
    channel.forget("held");
    channel.forget("created");
    await vi.waitFor(() =>
      expect(server.subscriptions.at(-1)?.request).toEqual({ unsubscribe: ["created"] }),
    );
    expect(server.subscribed()).toEqual(["held"]);
    held.release();
  });

  test("a refused subscription is visible on the view", async () => {
    const server = fakeHelmServer();
    const diagnostic = {
      code: "KST_HELM_COMMAND_REFUSED",
      fault: "user",
      message: "no such conversation",
      repair: { id: "list-conversations", params: {} },
    };
    server.replySubscriptions(() => ({ status: 404, body: { ok: false, error: diagnostic } }));
    const { channel } = open(server);
    const view = channel.subscribe("missing");
    const changed = vi.fn();
    view.onChange(changed);
    await vi.waitFor(() =>
      expect(view.failure()).toEqual({
        kind: "diagnostic",
        requestId: null,
        command: "subscribe",
        diagnostic,
      }),
    );
    expect(changed).toHaveBeenCalled();
  });

  test("an invalid history frame is a stream protocol error and reconnects with the cursors kept", async () => {
    const { server, channel } = open();
    const view = channel.subscribe("c1");
    await vi.waitFor(() => expect(server.streams).toHaveLength(1));
    server.stream().push(new FakeFeed().snapshot());
    await vi.waitFor(() => expect(view.cursor()?.seq).toBe(0));
    server.stream().push(`event: history\ndata: {"revision":1,"kind":"status"}\n\n`);
    await vi.waitFor(() => expect(server.streams).toHaveLength(2));
    expect(channel.link().linkFailure).toMatch(/history status frame is invalid/);
    expect(server.stream().headers.get("x-karst-conversation-cursors")).toBe("c1=inc1.0");
  });

  test("an undecodable record drops every cursor so each conversation resumes from a fresh snapshot", async () => {
    const { server, channel } = open();
    const view = channel.subscribe("c1");
    await vi.waitFor(() => expect(server.streams).toHaveLength(1));
    server.stream().push(new FakeFeed().snapshot());
    await vi.waitFor(() => expect(view.cursor()?.seq).toBe(0));
    server.stream().push(`id: inc1.1\nevent: event\ndata: {"kind":"event"}\n\n`);
    await vi.waitFor(() => expect(server.streams).toHaveLength(2));
    expect(channel.link().linkFailure).toMatch(/conversation record is invalid/);
    expect(server.stream().headers.get("x-karst-conversation-cursors")).toBe("c1=");
    expect(server.subscriptions.map((entry) => entry.request)).toEqual([
      { subscribe: [{ conversationId: "c1" }] },
    ]);
  });

  test("a refused event request is visible and retried", async () => {
    const server = fakeHelmServer();
    let refusals = 0;
    const fetch = async (input: string, init: RequestInit): Promise<Response> => {
      if (input.endsWith("/events") && refusals < 1) {
        refusals += 1;
        return new Response("project-client-refused", { status: 403 });
      }
      return server.fetch(input, init);
    };
    channel = createConversationsChannel({
      fetch,
      clientId: () => CLIENT,
      retry: { initialMs: 1, maxMs: 4 },
    });
    const failures: string[] = [];
    channel.onLink((view) => {
      if (view.linkFailure !== null) failures.push(view.linkFailure);
    });
    channel.connect();
    await vi.waitFor(() => expect(server.streams).toHaveLength(1));
    expect(failures[0]).toBe("conversation events refused: HTTP 403 project-client-refused");
  });

  test("commands post to the conversation's route with the client header and surface coded refusals", async () => {
    const server = fakeHelmServer();
    channel = createConversationsChannel({
      fetch: server.fetch,
      clientId: () => CLIENT,
      requestId: () => "req-1",
    });
    const accepted = await channel.command("pi/a b", { type: "prompt", message: "hi" });
    expect(accepted.ok).toBe(true);
    expect(server.commands[0]?.conversationId).toBe("pi/a b");
    expect(server.commands[0]?.headers.get("x-karst-project-client")).toBe(CLIENT);
    expect(server.commands[0]?.headers.get("content-type")).toBe("application/json");
    expect(server.commands[0]?.request).toEqual({
      id: "req-1",
      command: { type: "prompt", message: "hi" },
    });

    const diagnostic = {
      code: "KST_AGENT_ATTACHMENT_REFUSED",
      fault: "user",
      message: "held by karst agent",
      repair: { id: "stop-terminal-agent", params: {} },
    };
    server.reply((request) => ({
      status: 200,
      body: { id: request.id, ok: false, failure: { kind: "diagnostic", diagnostic } },
    }));
    const refused = await channel.command("c1", { type: "start" });
    expect(refused).toEqual({
      ok: false,
      failure: { kind: "diagnostic", requestId: "req-1", command: "start", diagnostic },
    });

    server.reply(() => ({ status: 403, body: "project-client-refused" }));
    const forbidden = await channel.command("c1", { type: "abort" });
    expect(forbidden.ok ? null : forbidden.failure).toMatchObject({
      kind: "transport",
      command: "abort",
    });
  });

  test("context-sensitive requests carry the conversation's token captured before fetch", async () => {
    const server = fakeHelmServer();
    let release!: (response: Response) => void;
    const delayed = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const bodies: unknown[] = [];
    const fetch = (input: string, init: RequestInit): Promise<Response> => {
      if (input.endsWith("/commands")) {
        bodies.push(JSON.parse(init.body as string) as unknown);
        return delayed;
      }
      return server.fetch(input, init);
    };
    channel = createConversationsChannel({
      fetch,
      clientId: () => CLIENT,
      requestId: () => "token-request",
    });
    channel.connect();
    const view = channel.subscribe("c1");
    await vi.waitFor(() => expect(server.streams).toHaveLength(1));
    const feed = new FakeFeed();
    feed.action({
      type: "replace-conversation",
      contextToken: "context-a",
      state: {
        thinkingLevel: "off",
        isStreaming: false,
        isCompacting: false,
        sessionId: "c1",
      },
      messages: [],
      tree: { leafId: null, entries: [] },
    });
    server.stream().push(feed.snapshot());
    await vi.waitFor(() => expect(view.state()?.contextToken).toBe("context-a"));
    const sending = channel.command("c1", { type: "prompt", message: "for A" });
    server.stream().push(
      feed.action({
        type: "replace-conversation",
        contextToken: "context-b",
        state: {
          thinkingLevel: "off",
          isStreaming: false,
          isCompacting: false,
          sessionId: "c1",
        },
        messages: [],
        tree: { leafId: null, entries: [] },
      }),
    );
    await vi.waitFor(() => expect(view.state()?.contextToken).toBe("context-b"));
    expect(bodies[0]).toEqual({
      id: "token-request",
      command: { type: "prompt", message: "for A" },
      expectedContextToken: "context-a",
    });
    release(
      new Response(JSON.stringify({ id: "token-request", ok: true, command: "prompt" }), {
        status: 200,
      }),
    );
    expect((await sending).ok).toBe(true);
  });

  test("decodes a held refusal whose body is far longer than the display excerpt", async () => {
    const server = fakeHelmServer();
    channel = createConversationsChannel({
      fetch: server.fetch,
      clientId: () => CLIENT,
      requestId: () => "req-1",
    });
    const diagnostic = {
      code: "KST_AGENT_ATTACHMENT_REFUSED",
      fault: "user",
      message: `held by karst agent: ${"x".repeat(4000)}`,
      repair: {
        id: "stop-terminal-agent",
        params: { holder: "terminal", detail: "y".repeat(2000) },
      },
    };
    server.reply((request) => ({
      status: 409,
      body: { id: request.id, ok: false, failure: { kind: "diagnostic", diagnostic } },
    }));
    const refused = await channel.command("c1", { type: "start" });
    expect(refused).toEqual({
      ok: false,
      failure: { kind: "diagnostic", requestId: "req-1", command: "start", diagnostic },
    });

    server.reply(() => ({ status: 502, body: `not json ${"z".repeat(2000)}` }));
    const garbled = await channel.command("c1", { type: "abort" });
    const message =
      garbled.ok || garbled.failure.kind !== "transport" ? "" : garbled.failure.message;
    expect(message).toMatch(/^abort refused: HTTP 502 "not json z+$/);
    expect(message.length).toBeLessThan(600);
  });

  test("create posts a Helm conversation and list reads the catalogue", async () => {
    const server = fakeHelmServer();
    channel = createConversationsChannel({
      fetch: server.fetch,
      clientId: () => CLIENT,
      requestId: () => "create-1",
    });
    server.replyCreate(() => ({ status: 200, body: { ok: true, conversationId: "new-1" } }));
    expect(await channel.create()).toEqual({ ok: true, conversationId: "new-1" });
    expect(server.creates).toEqual(["create-1"]);
    const row = {
      id: "new-1",
      preview: "",
      created: null,
      modified: null,
      active: true,
      persisted: false,
      policy: { refusedCommands: [] },
    };
    server.replyList(() => ({ status: 200, body: { sessions: [row] } }));
    expect(await channel.list()).toEqual({ ok: true, list: { sessions: [row] } });
    const diagnostic = {
      code: "KST_AGENT_ATTACHMENT_REFUSED",
      fault: "user",
      message: "held",
      repair: { id: "stop-terminal-agent", params: {} },
    };
    server.replyCreate(() => ({ status: 409, body: { ok: false, error: diagnostic } }));
    expect(await channel.create()).toEqual({
      ok: false,
      failure: { kind: "diagnostic", requestId: "create-1", command: "create", diagnostic },
    });
  });

  test("without a client id nothing is sent and the reason is visible", async () => {
    const server = fakeHelmServer();
    const { channel } = open(server, () => null);
    const view = channel.subscribe("c1");
    await vi.waitFor(() =>
      expect(channel.link().linkFailure).toBe("the page carries no project client id"),
    );
    const result = await channel.command("c1", { type: "start" });
    expect(result.ok ? null : result.failure).toMatchObject({
      kind: "transport",
      message: "the page carries no project client id",
    });
    expect(view.failure()).toBeNull();
    expect(server.streams).toHaveLength(0);
    expect(server.commands).toHaveLength(0);
    expect(server.subscriptions).toHaveLength(0);
  });

  test("an unavailable frame shows the failure and stops the wait; only a system fault is requested again", async () => {
    const server = fakeHelmServer();
    let clientId: string | null = null;
    const { channel } = open(server, () => clientId);
    const gone = channel.subscribe("gone");
    const broken = channel.subscribe("broken");
    const changed = vi.fn();
    gone.onChange(changed);
    await vi.waitFor(() =>
      expect(channel.link().linkFailure).toBe("the page carries no project client id"),
    );
    clientId = CLIENT;
    await vi.waitFor(() => expect(server.streams).toHaveLength(1));
    expect(server.stream().headers.get("x-karst-conversation-cursors")).toBe("gone=,broken=");
    const notFound = {
      code: "KST_HELM_COMMAND_REFUSED",
      fault: "user",
      message: "helm command refused (session-not-found)",
      repair: { id: "list-conversations", params: { reason: "session-not-found" } },
    } as const;
    const unreadable = {
      code: "KST_PROJECT_HOST_OPERATION_FAILED",
      fault: "system",
      message: "project foundation host operation failed",
      repair: { id: "report-system-fault", params: { reason: "session-state-failed" } },
    } as const;
    server.stream().unavailable("gone", notFound);
    server.stream().unavailable("broken", unreadable);
    await vi.waitFor(() =>
      expect(gone.failure()).toEqual({
        kind: "diagnostic",
        requestId: null,
        command: "subscribe",
        diagnostic: notFound,
      }),
    );
    expect(changed).toHaveBeenCalled();
    expect(gone.state()).toBeNull();
    // Only the user fault is final; the system fault is retried.
    expect(gone.refused()).toBe(true);
    expect(broken.refused()).toBe(false);
    // The system fault is requested again after backoff; it is shown until its snapshot arrives.
    await vi.waitFor(() =>
      expect(server.subscriptions.map((entry) => entry.request)).toEqual([
        { subscribe: [{ conversationId: "broken" }] },
      ]),
    );
    expect(broken.failure()).toEqual({
      kind: "diagnostic",
      requestId: null,
      command: "subscribe",
      diagnostic: unreadable,
    });
    server.stream().push(new FakeFeed("broken").snapshot());
    await vi.waitFor(() => expect(broken.failure()).toBeNull());
    // An id that names no conversation is never requested again on this stream.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(server.subscriptions.map((entry) => entry.request)).toEqual([
      { subscribe: [{ conversationId: "broken" }] },
    ]);
    expect(gone.failure()).not.toBeNull();
    expect(server.subscribed()).toEqual(["broken"]);
  });

  test("a subscription made before the stream opens rides in its header, not in a subscriptions request", async () => {
    const server = fakeHelmServer();
    let clientId: string | null = null;
    const { channel } = open(server, () => clientId);
    const view = channel.subscribe("c1");
    await vi.waitFor(() =>
      expect(channel.link().linkFailure).toBe("the page carries no project client id"),
    );
    clientId = CLIENT;
    await vi.waitFor(() => expect(server.streams).toHaveLength(1));
    expect(server.stream().headers.get("x-karst-conversation-cursors")).toBe("c1=");
    server.stream().push(new FakeFeed().snapshot());
    await vi.waitFor(() => expect(view.cursor()).toEqual({ incarnation: "inc1", seq: 0 }));
    expect(server.subscriptions).toEqual([]);
  });

  test("subscriptions requests are sent one at a time in order: a release waits for the subscribe before it", async () => {
    const server = fakeHelmServer();
    let hold: Promise<void> | undefined;
    let inFlight = 0;
    let most = 0;
    const fetch = async (input: string, init: RequestInit): Promise<Response> => {
      if (!input.endsWith("/subscriptions")) return server.fetch(input, init);
      inFlight += 1;
      most = Math.max(most, inFlight);
      try {
        await hold;
        return await server.fetch(input, init);
      } finally {
        inFlight -= 1;
      }
    };
    channel = createConversationsChannel({
      fetch,
      clientId: () => CLIENT,
      retry: { initialMs: 1, maxMs: 4 },
    });
    channel.connect();
    await vi.waitFor(() => expect(channel!.link().link).toBe("open"));
    const requests = () => server.subscriptions.map((entry) => entry.request);
    let open1!: () => void;
    hold = new Promise((resolve) => {
      open1 = resolve;
    });
    const first = channel.subscribe("c1");
    await vi.waitFor(() => expect(inFlight).toBe(1));
    first.release();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(inFlight).toBe(1);
    open1();
    await vi.waitFor(() =>
      expect(requests()).toEqual([
        { subscribe: [{ conversationId: "c1" }] },
        { unsubscribe: ["c1"] },
      ]),
    );
    expect(server.subscribed()).toEqual([]);

    // Released and subscribed again behind a held request: the fresh subscribe supersedes the release.
    let open2!: () => void;
    hold = new Promise((resolve) => {
      open2 = resolve;
    });
    const second = channel.subscribe("c1");
    await vi.waitFor(() => expect(inFlight).toBe(1));
    second.release();
    const third = channel.subscribe("c1");
    open2();
    await vi.waitFor(() =>
      expect(requests().slice(2)).toEqual([
        { subscribe: [{ conversationId: "c1" }] },
        { subscribe: [{ conversationId: "c1" }] },
      ]),
    );
    expect(server.subscribed()).toEqual(["c1"]);
    expect(most).toBe(1);
    server.stream().push(new FakeFeed().snapshot());
    await vi.waitFor(() => expect(third.cursor()).toEqual({ incarnation: "inc1", seq: 0 }));
  });

  test("a refused subscribe on an open stream is retried with backoff until it succeeds", async () => {
    const server = fakeHelmServer();
    const diagnostic = {
      code: "KST_HELM_COMMAND_REFUSED",
      fault: "user",
      message: "helm command refused (transition-busy): helm service is closing",
      repair: { id: "retry-after", params: { reason: "transition-busy" } },
    };
    let refusals = 2;
    server.replySubscriptions((_request, next) =>
      refusals-- > 0
        ? { status: 404, body: { ok: false, error: diagnostic } }
        : { status: 200, body: { ok: true, subscriptions: next } },
    );
    const { channel } = open(server);
    await vi.waitFor(() => expect(channel.link().link).toBe("open"));
    const view = channel.subscribe("late");
    await vi.waitFor(() =>
      expect(view.failure()).toEqual({
        kind: "diagnostic",
        requestId: null,
        command: "subscribe",
        diagnostic,
      }),
    );
    // Only `session-not-found` says the conversation is gone.
    expect(view.refused()).toBe(false);
    await vi.waitFor(() => expect(server.subscribed()).toEqual(["late"]));
    expect(server.subscriptions.map((entry) => entry.request)).toEqual(
      Array.from({ length: 3 }, () => ({ subscribe: [{ conversationId: "late" }] })),
    );
    // The failure stays until the requested snapshot arrives.
    expect(view.failure()).not.toBeNull();
    server.stream().push(new FakeFeed("late").snapshot());
    await vi.waitFor(() => expect(view.failure()).toBeNull());
  });

  test("a subscribe refused as session-not-found is final: refused and not requested again", async () => {
    const server = fakeHelmServer();
    server.replySubscriptions(() => ({
      status: 404,
      body: {
        ok: false,
        error: {
          code: "KST_HELM_COMMAND_REFUSED",
          fault: "user",
          message: "helm command refused (session-not-found)",
          repair: { id: "list-conversations", params: { reason: "session-not-found" } },
        },
      },
    }));
    const { channel } = open(server);
    await vi.waitFor(() => expect(channel.link().link).toBe("open"));
    const view = channel.subscribe("gone");
    await vi.waitFor(() => expect(view.refused()).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(server.subscriptions).toHaveLength(1);
  });

  test("a hung subscriptions request times out, is retried, and does not hold later changes", async () => {
    const server = fakeHelmServer();
    let hang = true;
    const fetch = (input: string, init: RequestInit): Promise<Response> => {
      if (input.endsWith("/subscriptions") && hang) {
        hang = false;
        return new Promise((_, reject) =>
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          ),
        );
      }
      return server.fetch(input, init);
    };
    channel = createConversationsChannel({
      fetch,
      clientId: () => CLIENT,
      retry: { initialMs: 1, maxMs: 4 },
      subscriptionTimeoutMs: 20,
    });
    channel.connect();
    await vi.waitFor(() => expect(channel!.link().link).toBe("open"));
    const view = channel.subscribe("a");
    const other = channel.subscribe("b");
    await vi.waitFor(() => expect(server.subscribed()).toEqual(["b", "a"]));
    expect(view.failure()).toEqual({
      kind: "transport",
      requestId: null,
      command: "subscribe",
      message: "subscribe request did not answer within 20 ms",
    });
    // A timed-out subscribe is retried, not refused.
    expect(view.refused()).toBe(false);
    expect(other.failure()).toBeNull();
  });

  test("a subscribe whose request throws becomes a failure and is retried", async () => {
    const server = fakeHelmServer();
    let throwNext = false;
    const clientId = (): string => {
      if (throwNext) {
        throwNext = false;
        throw new Error("client id unreadable");
      }
      return CLIENT;
    };
    channel = createConversationsChannel({
      fetch: server.fetch,
      clientId,
      retry: { initialMs: 1, maxMs: 4 },
    });
    channel.connect();
    await vi.waitFor(() => expect(channel!.link().link).toBe("open"));
    throwNext = true;
    const view = channel.subscribe("a");
    await vi.waitFor(() =>
      expect(view.failure()).toMatchObject({
        kind: "transport",
        message: "subscribe request failed: client id unreadable",
      }),
    );
    await vi.waitFor(() => expect(server.subscribed()).toEqual(["a"]));
    channel.subscribe("b");
    await vi.waitFor(() => expect(server.subscribed()).toEqual(["a", "b"]));
  });

  test("a failed unsubscribe is reconciled by the next ok reply and by the next events request", async () => {
    const server = fakeHelmServer();
    let refuseUnsubscribe = true;
    server.replySubscriptions((request, next) =>
      request.unsubscribe !== undefined && refuseUnsubscribe
        ? { status: 500, body: "unavailable" }
        : { status: 200, body: { ok: true, subscriptions: next } },
    );
    const { channel } = open(server);
    await vi.waitFor(() => expect(channel.link().link).toBe("open"));
    const a = channel.subscribe("a");
    channel.subscribe("b");
    await vi.waitFor(() => expect(server.subscribed()).toEqual(["a", "b"]));
    a.release();
    await vi.waitFor(() =>
      expect(server.subscriptions.at(-1)?.request).toEqual({ unsubscribe: ["a"] }),
    );
    expect(server.subscribed()).toEqual(["a", "b"]);
    refuseUnsubscribe = false;
    // The next ok reply names "a", which no view holds.
    channel.subscribe("c");
    await vi.waitFor(() => expect(server.subscribed()).toEqual(["b", "c"]));
    expect(server.subscriptions.at(-1)?.request).toEqual({ unsubscribe: ["a"] });

    refuseUnsubscribe = true;
    const d = channel.subscribe("d");
    await vi.waitFor(() => expect(server.subscribed()).toEqual(["b", "c", "d"]));
    d.release();
    await vi.waitFor(() =>
      expect(server.subscriptions.at(-1)?.request).toEqual({ unsubscribe: ["d"] }),
    );
    expect(server.subscribed()).toEqual(["b", "c", "d"]);
    // A reconnect replaces the service's set with exactly the held ids.
    server.stream().end();
    await vi.waitFor(() => expect(server.streams).toHaveLength(2));
    expect(server.stream().headers.get("x-karst-conversation-cursors")).toBe("b=,c=");
    expect(server.subscribed()).toEqual(["b", "c"]);
  });

  test("a snapshot whose session is another conversation is refused and the snapshot requested again", async () => {
    const { server, channel } = open();
    const view = channel.subscribe("c1");
    await vi.waitFor(() => expect(server.subscribed()).toEqual(["c1"]));
    const hydrate = (sessionId: string) => ({
      type: "hydrate-state" as const,
      state: { thinkingLevel: "off" as const, isStreaming: false, isCompacting: false, sessionId },
    });
    const wrong = new FakeFeed();
    wrong.action(hydrate("other"));
    server.stream().push(wrong.snapshot());
    await vi.waitFor(() =>
      expect(view.failure()).toMatchObject({
        kind: "transport",
        command: "subscribe",
        message: "snapshot for conversation c1 holds session other",
      }),
    );
    expect(view.state()).toBeNull();
    expect(view.cursor()).toBeNull();
    await vi.waitFor(() => expect(server.subscriptions).toHaveLength(2));
    expect(server.subscriptions[1]?.request).toEqual({ subscribe: [{ conversationId: "c1" }] });
    const right = new FakeFeed();
    right.action(hydrate("c1"));
    server.stream().push(right.snapshot());
    await vi.waitFor(() => expect(view.failure()).toBeNull());
    expect(view.state()?.session).toEqual({ id: "c1" });
  });

  test("bytes of any kind count as progress and restart the reconnect backoff", async () => {
    const server = fakeHelmServer();
    const delays: number[] = [];
    const real = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((handler: () => void, ms?: number) => {
      if (ms !== undefined && [7, 14, 28, 56].includes(ms)) delays.push(ms);
      return real(handler, ms);
    }) as typeof setTimeout);
    channel = createConversationsChannel({
      fetch: server.fetch,
      clientId: () => CLIENT,
      retry: { initialMs: 7, maxMs: 1000 },
    });
    channel.connect();
    const status = {
      incarnation: "service-1",
      latest: null,
      latestSequence: null,
      shortLength: 7,
      selection: { mode: "latest", generation: 0 },
      activation: null,
      active: null,
      served: null,
      agentEditing: false,
      untouchedStarter: null,
      starterContent: false,
    };
    const endings = [
      () => {},
      () => server.stream().push(": heartbeat\n\n"),
      () => {},
      () =>
        server
          .stream()
          .push(
            `event: history\ndata: ${JSON.stringify({ revision: 2, kind: "status", status })}\n\n`,
          ),
    ];
    for (const [index, before] of endings.entries()) {
      await vi.waitFor(() => expect(server.streams).toHaveLength(index + 1));
      before();
      server.stream().end();
    }
    await vi.waitFor(() => expect(server.streams).toHaveLength(5));
    expect(delays).toEqual([7, 7, 14, 7]);
    vi.restoreAllMocks();
  });
});

describe("attachment reads", () => {
  test("ask the image and file routes as bytes with the client header; a 404 says so, and an image must be PNG or JPEG", async () => {
    const requests: { path: string; headers: Headers }[] = [];
    const answers: Response[] = [
      new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
        headers: { "content-type": "image/png" },
      }),
      new Response("# Notes", {
        headers: { "content-type": "text/plain; charset=utf-8" },
      }),
      new Response('{"ok":false}', { status: 404 }),
      new Response("<svg/>", { headers: { "content-type": "image/svg+xml" } }),
      new Response(
        JSON.stringify({
          ok: false,
          error: {
            code: "KST_HELM_ATTACHMENT_UNREADABLE",
            fault: "system",
            message: "the session lists 2 images but holds 1",
            repair: { id: "inspect-session", params: {} },
          },
        }),
        { status: 409 },
      ),
      new Response("<html>gateway</html>", { status: 502 }),
    ];
    const reader = createConversationsChannel({
      clientId: () => CLIENT,
      fetch: async (input, init) => {
        requests.push({ path: input, headers: new Headers(init.headers) });
        return answers.shift()!;
      },
    });
    const image = await reader.attachment("chat 1", { kind: "image", timestamp: 1700, index: 2 });
    expect(image.ok && [...new Uint8Array(await image.blob.arrayBuffer())]).toEqual([
      0x89, 0x50, 0x4e, 0x47,
    ]);
    const file = await reader.attachment("chat 1", { kind: "file", id: "f1" });
    expect(file.ok && (await file.blob.text())).toBe("# Notes");
    expect(requests.map((request) => request.path)).toEqual([
      "/__karst/conversations/chat%201/images/1700/2",
      "/__karst/conversations/chat%201/files/f1",
    ]);
    expect(requests[0]!.headers.get("x-karst-project-client")).toBe(CLIENT);
    expect(await reader.attachment("chat 1", { kind: "file", id: "gone" })).toEqual({
      ok: false,
      notFound: true,
      message: "not found",
    });
    expect(await reader.attachment("chat 1", { kind: "image", timestamp: 1, index: 0 })).toEqual({
      ok: false,
      notFound: false,
      message: "attachment is not a PNG or JPEG image: image/svg+xml",
    });
    // A coded refusal reads as its message; any other body is not shown.
    expect(await reader.attachment("chat 1", { kind: "file", id: "f2" })).toEqual({
      ok: false,
      notFound: false,
      message: "the session lists 2 images but holds 1",
    });
    expect(await reader.attachment("chat 1", { kind: "file", id: "f3" })).toEqual({
      ok: false,
      notFound: false,
      message: "HTTP 502",
    });
    // An index that is no integer asks nothing.
    expect(
      await reader.attachment("chat 1", { kind: "image", timestamp: 1, index: 0.5 }),
    ).toMatchObject({ ok: false, notFound: false });
    expect(requests).toHaveLength(6);
    reader.close();
  });
});

describe("a signed-out refusal of the event stream", () => {
  const signedOut = () =>
    Response.json(
      { code: "KST_SIGN_IN_REQUIRED", fault: "user", message: "Sign in" },
      { status: 401 },
    );
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

  /** A channel whose events requests answer `refuse` until it returns undefined; then the server's stream. */
  function refusedChannel(refuse: () => Promise<Response | undefined> | Response | undefined) {
    const server = fakeHelmServer();
    let asked = 0;
    channel = createConversationsChannel({
      fetch: async (input, init) => {
        if (input !== "/__karst/conversations/events") return server.fetch(input, init);
        asked += 1;
        return (await refuse()) ?? server.fetch(input, init);
      },
      clientId: () => CLIENT,
      retry: { initialMs: 1, maxMs: 2 },
    });
    channel.connect();
    return { server, channel, asked: () => asked };
  }

  test("stops asking, keeps the state it shows, and asks again on resume", async () => {
    let signedIn = false;
    const { server, channel, asked } = refusedChannel(() => (signedIn ? undefined : signedOut()));
    const view = channel.subscribe("c1");
    await vi.waitFor(() => expect(asked()).toBe(1));
    await settle();
    expect(asked()).toBe(1);
    expect(channel.link().link).toBe("retrying");
    expect(channel.link().linkFailure).toMatch(
      /^conversation events refused: HTTP 401 .*KST_SIGN_IN_REQUIRED/,
    );

    // Nothing else is answered yet: the same refusal stops it again.
    channel.resume();
    await vi.waitFor(() => expect(asked()).toBe(2));
    await settle();
    expect(asked()).toBe(2);

    signedIn = true;
    channel.resume();
    await vi.waitFor(() => expect(channel.link().link).toBe("open"));
    const stream = server.stream();
    expect(stream.headers.get("x-karst-conversation-cursors")).toContain("c1");
    stream.push(new FakeFeed().snapshot());
    await vi.waitFor(() => expect(view.state()).not.toBeNull());
    expect(asked()).toBe(3);
  });

  test("close ends the wait", async () => {
    const { channel, asked } = refusedChannel(signedOut);
    await vi.waitFor(() => expect(asked()).toBe(1));
    await settle();
    channel.close();
    await vi.waitFor(() => expect(channel.link().link).toBe("closed"));
  });

  test("a resume while the refused request was in flight asks again, since that refusal may predate it", async () => {
    let answer: (response: Response) => void = () => undefined;
    let signedIn = false;
    const { channel, asked } = refusedChannel(() =>
      signedIn
        ? undefined
        : new Promise<Response>((resolve) => {
            answer = resolve;
          }),
    );
    await vi.waitFor(() => expect(asked()).toBe(1));
    channel.resume();
    signedIn = true;
    answer(signedOut());
    await vi.waitFor(() => expect(channel.link().link).toBe("open"));
    expect(asked()).toBe(2);
  });

  test("a resume during a stream or a backoff changes nothing", async () => {
    let failures = 2;
    const { channel, asked } = refusedChannel(() => {
      if (failures === 0) return undefined;
      failures -= 1;
      return new Response("down", { status: 503 });
    });
    channel.resume();
    await vi.waitFor(() => expect(channel.link().link).toBe("open"));
    channel.resume();
    await settle();
    expect(channel.link().link).toBe("open");
    expect(asked()).toBe(3);
  });

  test.each([
    [
      "a store fault",
      () => Response.json({ code: "KST_ACCOUNT_STORE_UNAVAILABLE" }, { status: 503 }),
    ],
    [
      "a role refusal, which no user change answers",
      () => Response.json({ code: "KST_ROLE_REQUIRED" }, { status: 403 }),
    ],
    ["a 401 with no code, from no gate of ours", () => new Response("no", { status: 401 })],
    ["a network error", () => Promise.reject(new TypeError("offline"))],
  ])("keeps retrying on %s", async (_name, refuse) => {
    const { channel, asked } = refusedChannel(refuse);
    await vi.waitFor(() => expect(asked()).toBeGreaterThan(3));
    expect(channel.link().link).not.toBe("open");
  });

  test("the shell's resume reaches the page channel, and a page with none hears nothing", async () => {
    expect(() => resumeHelmPageChannel()).not.toThrow();
    const { channel, asked } = refusedChannel(signedOut);
    setHelmPageChannel(channel);
    try {
      await vi.waitFor(() => expect(asked()).toBe(1));
      await settle();
      resumeHelmPageChannel();
      await vi.waitFor(() => expect(asked()).toBe(2));
    } finally {
      setHelmPageChannel(undefined);
    }
  });
});

describe("readHelmSse", () => {
  const frames = async (chunks: readonly string[], max = 1024) => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    });
    const out = [];
    for await (const read of readHelmSse(body, max)) out.push(...read);
    return out;
  };

  test("reassembles lines split anywhere, including between CR and LF", async () => {
    const wire =
      "id: a.1\r\nevent: event\r\ndata: one\r\ndata: two\r\n\r\n: beat\n\ndata: three\n\n";
    const expected = [
      { id: "a.1", event: "event", data: "one\ntwo" },
      { id: null, event: null, data: "three" },
    ];
    expect(await frames([wire])).toEqual(expected);
    // oxlint-disable-next-line typescript/no-misused-spread -- one ASCII character per chunk splits lines anywhere
    expect(await frames([...wire])).toEqual(expected);
  });

  test("a long line arriving in many chunks is decoded whole and still bounded", async () => {
    const long = "x".repeat(50_000);
    const wire = `data: ${long}\n\n`;
    const chunks = Array.from({ length: Math.ceil(wire.length / 7) }, (_, index) =>
      wire.slice(index * 7, index * 7 + 7),
    );
    expect(await frames(chunks, 60_000)).toEqual([{ id: null, event: null, data: long }]);
    await expect(frames(chunks, 40_000)).rejects.toThrow("helm SSE event exceeds its bound");
  });
});

describe("readHelmClientId", () => {
  test("reads the shell bootstrap while present, then the page attribute", () => {
    const script = document.createElement("script");
    script.type = "application/json";
    script.setAttribute("data-project-bootstrap", "");
    script.textContent = JSON.stringify({ browserClientId: CLIENT });
    document.body.append(script);
    expect(readHelmClientId(document)).toBe(CLIENT);
    script.remove();
    expect(readHelmClientId(document)).toBeNull();
    document.documentElement.setAttribute(
      HELM_CLIENT_ATTRIBUTE,
      "pbc1_ffffffffffffffffffffffffffffffff",
    );
    expect(readHelmClientId(document)).toBe("pbc1_ffffffffffffffffffffffffffffffff");
  });
});

describe("the page channel's app executor", () => {
  test("runs an open request naming this document under the channel's client id, and keeps the document subscribed for the turn once its chat is gone", async () => {
    const server = fakeHelmServer();
    vi.stubGlobal("fetch", server.fetch);
    document.documentElement.setAttribute(HELM_CLIENT_ATTRIBUTE, CLIENT);
    try {
      const page = helmPageChannel();
      page.connect();
      const view = page.subscribe("c1");
      await vi.waitFor(() => expect(server.subscribed()).toEqual(["c1"]));
      const feed = new FakeFeed();
      server.stream().push(feed.snapshot());
      server.stream().push(feed.event({ type: "agent_start" }));
      server.stream().push(
        feed.action({
          type: "app-request-opened",
          request: { requestId: "r1", clientId: CLIENT, kind: "observe", intent: "Look" },
        }),
      );
      // No shell installed a page port in this document: it says it cannot run the request.
      await vi.waitFor(() =>
        expect(server.commands.map((entry) => entry.request.command)).toEqual([
          { type: "app_started", requestId: "r1", from: "/", visibility: "visible" },
          {
            type: "app_result",
            requestId: "r1",
            visibility: "visible",
            unavailable: "no-page-port",
          },
        ]),
      );
      expect(server.commands[0]?.headers.get("x-karst-project-client")).toBe(CLIENT);
      // The chat that showed the conversation unmounts, as one mounted in the app does when the
      // agent navigates away from its page: the executor's own subscription keeps the document a
      // page of the conversation while the turn runs.
      view.release();
      server
        .stream()
        .push(feed.action({ type: "app-request-closed", requestId: "r1", reason: "completed" }));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(server.subscribed()).toEqual(["c1"]);
      expect(server.commands).toHaveLength(2);
      // The turn settled: the executor keeps its subscription for the linger, since a continuation
      // round may start the turn again, then releases it.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      server.stream().push(feed.event({ type: "agent_settled" }));
      await vi.advanceTimersByTimeAsync(APP_HOLD_LINGER_MS - 1);
      expect(server.subscribed()).toEqual(["c1"]);
      await vi.advanceTimersByTimeAsync(1);
      await vi.waitFor(() => expect(server.subscribed()).toEqual([]));
    } finally {
      vi.useRealTimers();
      setHelmPageChannel(undefined);
      vi.unstubAllGlobals();
    }
  });

  test("has the document report its page events from the first conversation's snapshot until no conversation is subscribed", async () => {
    const server = fakeHelmServer();
    vi.stubGlobal("fetch", server.fetch);
    document.documentElement.setAttribute(HELM_CLIENT_ATTRIBUTE, CLIENT);
    const reports: boolean[] = [];
    const holder = globalThis as { [PAGE_PORT]?: unknown };
    holder[PAGE_PORT] = { reportEvents: (on: boolean) => reports.push(on) };
    try {
      const page = helmPageChannel();
      page.connect();
      const first = page.subscribe("c1");
      await vi.waitFor(() => expect(server.subscribed()).toEqual(["c1"]));
      // Subscribing is not yet the host's answer: a visitor's page, which gets none, reports nothing.
      expect(reports).toEqual([]);
      server.stream().push(new FakeFeed("c1").snapshot());
      await vi.waitFor(() => expect(reports).toEqual([true]));
      const second = page.subscribe("c2");
      await vi.waitFor(() => expect(server.subscribed()).toEqual(["c1", "c2"]));
      server.stream().push(new FakeFeed("c2").snapshot());
      await vi.waitFor(() => expect(second.cursor()?.seq).toBe(0));
      first.release();
      await vi.waitFor(() => expect(server.subscribed()).toEqual(["c2"]));
      expect(reports).toEqual([true]);
      second.release();
      expect(reports).toEqual([true, false]);
      // A chat opened again turns it on at its snapshot.
      const again = page.subscribe("c1");
      await vi.waitFor(() => expect(server.subscribed()).toEqual(["c1"]));
      expect(reports).toEqual([true, false]);
      server.stream().push(new FakeFeed("c1", "inc2").snapshot());
      await vi.waitFor(() => expect(reports).toEqual([true, false, true]));
      again.release();
      expect(reports).toEqual([true, false, true, false]);
    } finally {
      delete holder[PAGE_PORT];
      setHelmPageChannel(undefined);
      vi.unstubAllGlobals();
    }
  });
});
