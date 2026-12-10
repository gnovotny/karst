// @vitest-environment jsdom
// A mount handle's conversation: the served runtime's `<Program>` as the page provider, a
// page program host whose named mounts bind like the browser shell's, and the browser
// conversations implementation (`@karst/chat`) over its fake conversation service.
//
// The host slot is module state of the runtime: this file installs it once and is its only user.
import { render } from "@solidjs/web";
import { createRoot, createSignal, flush, Show } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { Program, type ProgramHandle, type RunQuestion } from "../../src/programs/index";
import { CompactChat } from "../../../chat/src/chat";
import { conversations, type ConversationsImplementationV1 } from "../../src/conversations";
import { encodeOperationResult } from "../../../server-operation/src/index";
import { createConversationsChannel, type ConversationsChannel } from "../../../chat/src/binding";
import { installApplicationConversations } from "../../../chat/src/conversations";
import {
  FakeFeed,
  fakeHelmServer,
  userMessage,
  type FakeHelmServer,
} from "../../../chat/test/helpers/fake-helm-server";
import {
  installProgramsOperations,
  Program as RuntimeProgram,
  type ProgramOperations,
} from "../../src/image/program";
import { installProgramHost, type ProgramMountStatus } from "../../src/image/program-host";

const CLIENT = "pbc1_0123456789abcdef0123456789abcdef";
const IMPLEMENTATION = Symbol.for("karst.conversations.v1");
const PROVIDER = Symbol.for("karst.programs.provider.v7");
const slot = globalThis as Record<PropertyKey, unknown>;
const STATUS: ProgramMountStatus = Object.freeze({
  phase: "starting",
  settledHead: null,
  compatibility: null,
  runningRevision: null,
  streaming: false,
  error: null,
  resetSignals: Object.freeze([]),
});

// The page host: a named mount reports a status after each binding change, as the shell's does.
// With `slowNames` a named mount does not know its program until `resolveNames` (the shell's first
// `resolveName` answer); otherwise it knows at once.
const bindings = new Map<string, string | null>();
const named = new Set<{ readonly name: string; resolved: boolean; readonly notify: () => void }>();
let slowNames = false;
/** Programs the page's caller cannot write, as `resolve-name` tells a named mount. */
const unwritable = new Set<string>();
/** The live id mounts: program id and props. */
const idMounts = new Set<{
  readonly programId: string;
  readonly props: Readonly<Record<string, unknown>> | undefined;
}>();
installProgramHost({
  mount(request) {
    const listeners = new Set<(status: ProgramMountStatus) => void>();
    const row = {
      name: request.name ?? "",
      resolved: !slowNames,
      notify: () => {
        for (const listener of [...listeners]) listener(STATUS);
      },
    };
    if (request.name !== undefined) named.add(row);
    const idMount =
      request.programId === undefined
        ? undefined
        : { programId: request.programId, props: request.props };
    if (idMount !== undefined) idMounts.add(idMount);
    return {
      status: () => STATUS,
      programId: () =>
        request.name === undefined
          ? request.programId!
          : row.resolved
            ? (bindings.get(request.name) ?? null)
            : undefined,
      writable: () =>
        request.name === undefined || !unwritable.has(bindings.get(request.name) ?? ""),
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      dispose() {
        named.delete(row);
        if (idMount !== undefined) idMounts.delete(idMount);
      },
    };
  },
});

/** The project stream's `program-name-bound` / `program-name-freed` for `name`. */
function bind(name: string, programId: string | null): void {
  bindings.set(name, programId);
  for (const row of named) if (row.name === name && row.resolved) row.notify();
}

/** The first name resolution of every mount of `name` answers. */
function resolveNames(name: string): void {
  for (const row of named) {
    if (row.name !== name || row.resolved) continue;
    row.resolved = true;
    row.notify();
  }
}

let server: FakeHelmServer;
let channel: ConversationsChannel;
let generate: ReturnType<typeof vi.fn<ProgramOperations["generate"]>>;
const cleanup: (() => void)[] = [];

const unused = async (): Promise<never> => {
  throw new Error("not in this test");
};

beforeEach(() => {
  server = fakeHelmServer();
  channel = createConversationsChannel({
    fetch: server.fetch,
    clientId: () => CLIENT,
    retry: { initialMs: 1, maxMs: 4 },
  });
  // The generation status read always fails here: only events settle a run.
  installApplicationConversations({
    channel: () => channel,
    questions: () => ({ submit: unused, cancel: unused, fail: unused, skip: unused }),
    runStatus: () => async () => undefined,
  });
  slot[PROVIDER] = Object.freeze({ revision: 7, Program: RuntimeProgram });
  generate = vi.fn<ProgramOperations["generate"]>(async () => ({
    ok: true,
    programId: "dash-1",
    runId: "mgr1_1",
  }));
  installProgramsOperations({
    generate,
    status: unused,
    cancel: unused,
    repair: unused,
    save: unused,
    release: unused,
    reset: unused,
  });
});

afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
  channel.close();
  bindings.clear();
  idMounts.clear();
  unwritable.clear();
  slowNames = false;
  delete slot[IMPLEMENTATION];
  delete slot[PROVIDER];
  document.body.replaceChildren();
});

async function settled(assertion: () => void): Promise<void> {
  await vi.waitFor(() => {
    flush();
    assertion();
  });
}

function mount(element: () => unknown): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(element as never, host);
  cleanup.push(dispose);
  flush();
  return host;
}

/** A named mount and its transcript, the handle kept in a signal. */
function mountWithTranscript(props: { readonly name: string } | { readonly id: string }): {
  readonly host: HTMLElement;
  readonly handle: () => ProgramHandle | undefined;
} {
  const [handle, setHandle] = createSignal<ProgramHandle>();
  const host = mount(() => (
    <section>
      <Program {...(props as { name: string })} ref={setHandle} fallback={<i>empty</i>} />
      <CompactChat conversation={handle()?.conversation} />
    </section>
  ));
  return { host, handle };
}

function sendReply(queued: boolean): void {
  server.reply((request) => ({
    status: 200,
    body: {
      id: request.id,
      ok: true,
      command: request.command.type,
      ...(request.command.type === "send" ? { data: { queued } } : {}),
    },
  }));
}

const transcriptId = (host: HTMLElement): string | null | undefined =>
  host
    .querySelector("[data-conversation-transcript]")
    ?.getAttribute("data-conversation-transcript");

describe("handle.conversation on a named mount", () => {
  test("the first send generates; a send during that create waits, shown as queued, then goes to the new program's chat", async () => {
    let started!: (value: { ok: true; programId: string; runId: string }) => void;
    generate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          started = resolve;
        }),
    );
    const { host, handle } = mountWithTranscript({ name: "dash" });
    await settled(() => expect(transcriptId(host)).toBe(""));
    const conversation = handle()!.conversation;
    expect(handle()!.conversation).toBe(conversation);
    expect(conversation.state.id).toBeUndefined();
    expect(server.createRequests).toEqual([]);

    sendReply(true);
    const first = conversation.send("make a sales dashboard");
    await settled(() => expect(generate).toHaveBeenCalledTimes(1));
    // The first send's run may ask in this conversation.
    expect(generate.mock.calls[0]![0]).toEqual({
      prompt: "make a sales dashboard",
      name: "dash",
      interactive: true,
    });
    const second = conversation.send("add a chart");
    // Both texts show until answered: the first until its create answers.
    await settled(() =>
      expect(
        [...host.querySelectorAll("[data-conversation-queued]")].map((item) => item.textContent),
      ).toEqual(["Queued: make a sales dashboard", "Queued: add a chart"]),
    );
    expect(conversation.state.queue.host).toEqual(["make a sales dashboard", "add a chart"]);
    expect(server.commands).toEqual([]);

    started({ ok: true, programId: "dash-1", runId: "mgr1_1" });
    expect(await first).toEqual({ ok: true, queued: false });
    expect(await second).toEqual({ ok: true, queued: true });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(server.createRequests).toEqual([
      { id: server.creates[0], kind: "program", programId: "dash-1" },
    ]);
    expect(
      server.commands.map((command) => [command.conversationId, command.request.command]),
    ).toEqual([["chat-of-dash-1", { type: "send", message: "add a chart" }]]);
    await settled(() => expect(transcriptId(host)).toBe("chat-of-dash-1"));
    expect(conversation.state.id).toBe("chat-of-dash-1");
    expect(conversation.id).toBe("chat-of-dash-1");
    expect(conversation.state.queue.host).toEqual([]);
    await settled(() => expect(server.subscribed()).toEqual(["chat-of-dash-1"]));
    const feed = new FakeFeed("chat-of-dash-1");
    feed.event(userMessage("make a sales dashboard"));
    server.stream().push(feed.snapshot());
    await settled(() =>
      expect(host.querySelector('[data-helm-message="user"]')?.textContent).toContain(
        "make a sales dashboard",
      ),
    );

    // The name binds to the generated program: nothing switches, nothing is asked again.
    bind("dash", "dash-1");
    await Promise.resolve();
    flush();
    expect(transcriptId(host)).toBe("chat-of-dash-1");
    expect(server.creates).toHaveLength(1);

    // Later sends are chat turns on that conversation.
    sendReply(false);
    expect(await conversation.send("make it blue")).toEqual({ ok: true, queued: false });
    expect(server.commands.at(-1)).toMatchObject({
      conversationId: "chat-of-dash-1",
      request: { command: { type: "send", message: "make it blue" } },
    });
    expect(generate).toHaveBeenCalledTimes(1);
  });

  test("a program this caller cannot write reads as no program: the first send generates theirs and leaves it untouched", async () => {
    bind("dash", "project-1");
    unwritable.add("project-1");
    const { host, handle } = mountWithTranscript({ name: "dash" });
    await settled(() => expect(transcriptId(host)).toBe(""));
    const conversation = handle()!.conversation;
    expect(conversation.state.id).toBeUndefined();
    await Promise.resolve();
    expect(server.createRequests).toEqual([]);

    sendReply(false);
    expect(await conversation.send("make it mine")).toEqual({ ok: true, queued: false });
    expect(generate.mock.calls[0]![0]).toEqual({
      prompt: "make it mine",
      name: "dash",
      interactive: true,
    });
    expect(server.commands).toEqual([]);

    // The name answers their own program now, which they write: its chat is theirs.
    bind("dash", "dash-1");
    await settled(() => expect(transcriptId(host)).toBe("chat-of-dash-1"));
    expect(
      server.createRequests.map((request) =>
        request.kind === "program" ? request.programId : null,
      ),
    ).toEqual(["dash-1"]);
    expect(await conversation.send("make it blue")).toEqual({ ok: true, queued: false });
    expect(server.commands.map((command) => command.conversationId)).toEqual(["chat-of-dash-1"]);

    // Freed, the name answers the project's again: back to no chat.
    bind("dash", "project-1");
    await settled(() => expect(transcriptId(host)).toBe(""));
  });

  test("a refused create refuses the sends that waited for it; a later send generates again", async () => {
    const busy = {
      ok: false as const,
      code: "KST_PROGRAM_GENERATION_REFUSED",
      reason: "busy",
      message: "busy",
    };
    let refused!: (value: typeof busy) => void;
    generate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          refused = resolve;
        }),
    );
    const { handle } = mountWithTranscript({ name: "dash" });
    await settled(() => expect(handle()).toBeDefined());
    const conversation = handle()!.conversation;
    const first = conversation.send("first");
    await settled(() => expect(generate).toHaveBeenCalledTimes(1));
    const second = conversation.send("second");
    refused(busy);
    expect(await first).toBe(busy);
    expect(await second).toBe(busy);
    expect(conversation.state.queue.host).toEqual([]);
    expect(server.creates).toEqual([]);
    expect(server.commands).toEqual([]);
    expect(await conversation.send("third")).toEqual({ ok: true, queued: false });
    expect(generate.mock.calls.map(([request]) => request.prompt)).toEqual(["first", "third"]);
  });

  test("reset switches the transcript; two mounts of one name share one subscription; disposal releases it", async () => {
    bind("dash", "p1");
    const [handles, setHandles] = createSignal<readonly (ProgramHandle | undefined)[]>([
      undefined,
      undefined,
    ]);
    const set = (index: number) => (handle: ProgramHandle) =>
      setHandles((all) => all.map((value, at) => (at === index ? handle : value)));
    const host = mount(() => (
      <main>
        <section id="a">
          <Program name="dash" ref={set(0)} />
          <CompactChat conversation={handles()[0]?.conversation} />
        </section>
        <section id="b">
          <Program name="dash" ref={set(1)} />
          <CompactChat conversation={handles()[1]?.conversation} composer={false} />
        </section>
      </main>
    ));
    const first = host.querySelector<HTMLElement>("#a")!;
    const second = host.querySelector<HTMLElement>("#b")!;
    await settled(() =>
      expect([transcriptId(first), transcriptId(second)]).toEqual(["chat-of-p1", "chat-of-p1"]),
    );
    expect(handles()[0]!.conversation).not.toBe(handles()[1]!.conversation);
    expect(server.createRequests).toEqual([
      { id: server.creates[0], kind: "program", programId: "p1" },
    ]);
    await settled(() => expect(server.subscribed()).toEqual(["chat-of-p1"]));
    const subscribes = server.subscriptions.filter(
      (entry) => entry.request.subscribe !== undefined,
    ).length;
    const feed = new FakeFeed("chat-of-p1");
    feed.event(userMessage("first program"));
    server.stream().push(feed.snapshot());
    await settled(() =>
      expect(
        [first.textContent, second.textContent].every((text) => text?.includes("first program")),
      ).toBe(true),
    );

    // `reset` frees the name: both transcripts empty and the subscription is released.
    bind("dash", null);
    await settled(() => expect([transcriptId(first), transcriptId(second)]).toEqual(["", ""]));
    expect(first.textContent).not.toContain("first program");
    expect(handles()[0]!.conversation.state.id).toBeUndefined();
    await settled(() => expect(server.subscribed()).toEqual([]));

    // The next program's chat replaces it.
    bind("dash", "p2");
    await settled(() =>
      expect([transcriptId(first), transcriptId(second)]).toEqual(["chat-of-p2", "chat-of-p2"]),
    );
    expect(
      server.createRequests.map((request) =>
        request.kind === "program" ? request.programId : null,
      ),
    ).toEqual(["p1", "p2"]);
    await settled(() => expect(server.subscribed()).toEqual(["chat-of-p2"]));
    expect(
      server.subscriptions.filter((entry) => entry.request.subscribe !== undefined),
    ).toHaveLength(subscribes + 1);

    cleanup.splice(0)[0]!();
    await settled(() => expect(server.subscribed()).toEqual([]));
  });
});

describe("handle.conversation joins, waits and settles", () => {
  test("two first sends on one empty name: the joined create's text reaches the conversation as a send", async () => {
    generate.mockImplementationOnce(async () => ({
      ok: true,
      programId: "dash-1",
      runId: "mgr1_1",
    }));
    generate.mockImplementationOnce(async () => ({
      ok: true,
      programId: "dash-1",
      runId: "mgr1_1",
      joined: true,
    }));
    const [handles, setHandles] = createSignal<readonly (ProgramHandle | undefined)[]>([
      undefined,
      undefined,
    ]);
    const set = (index: number) => (handle: ProgramHandle) =>
      setHandles((all) => all.map((value, at) => (at === index ? handle : value)));
    mount(() => (
      <main>
        <Program name="dash" ref={set(0)} />
        <Program name="dash" ref={set(1)} />
      </main>
    ));
    await settled(() => expect(handles().every((handle) => handle !== undefined)).toBe(true));
    sendReply(true);
    const [first, second] = await Promise.all([
      handles()[0]!.conversation.send("make a dashboard"),
      handles()[1]!.conversation.send("make a sales dashboard"),
    ]);
    expect(first).toEqual({ ok: true, queued: false });
    expect(second).toEqual({ ok: true, queued: true });
    expect(generate.mock.calls.map(([request]) => request.prompt)).toEqual([
      "make a dashboard",
      "make a sales dashboard",
    ]);
    expect(
      server.commands.map((command) => [command.conversationId, command.request.command]),
    ).toEqual([["chat-of-dash-1", { type: "send", message: "make a sales dashboard" }]]);
    await settled(() =>
      expect(handles().map((handle) => handle!.conversation.state.id)).toEqual([
        "chat-of-dash-1",
        "chat-of-dash-1",
      ]),
    );
    expect(handles()[1]!.conversation.state.queue.host).toEqual([]);
  });

  test("a send before the name resolved waits for it: a bound name gets a chat turn, an empty one generates", async () => {
    slowNames = true;
    bind("bound", "p1");
    const boundMount = mountWithTranscript({ name: "bound" });
    const emptyMount = mountWithTranscript({ name: "empty" });
    await settled(() =>
      expect(boundMount.handle() !== undefined && emptyMount.handle() !== undefined).toBe(true),
    );
    sendReply(false);
    const chat = boundMount.handle()!.conversation.send("hello");
    const created = emptyMount.handle()!.conversation.send("make a form");
    await settled(() =>
      expect(boundMount.host.querySelector("[data-conversation-queued]")?.textContent).toBe(
        "Queued: hello",
      ),
    );
    await Promise.resolve();
    expect(generate).not.toHaveBeenCalled();
    expect(server.createRequests).toEqual([]);
    expect(server.commands).toEqual([]);

    resolveNames("bound");
    expect(await chat).toEqual({ ok: true, queued: false });
    expect(
      server.commands.map((command) => [command.conversationId, command.request.command]),
    ).toEqual([["chat-of-p1", { type: "send", message: "hello" }]]);
    expect(generate).not.toHaveBeenCalled();
    resolveNames("empty");
    expect(await created).toEqual({ ok: true, queued: false });
    expect(generate.mock.calls.map(([request]) => [request.prompt, request.name])).toEqual([
      ["make a form", "empty"],
    ]);
  });

  test("a mount's waiting send shows only in its own state, not in an opened conversation on the same chat", async () => {
    // Both stores hold the one frozen state the channel reduced; the mount's reconcile adds its
    // waiting send to the queue and must not reach the other store through that shared object.
    bind("dash", "p1");
    const { host, handle } = mountWithTranscript({ name: "dash" });
    await settled(() => expect(transcriptId(host)).toBe("chat-of-p1"));
    await settled(() => expect(server.subscribed()).toEqual(["chat-of-p1"]));
    const feed = new FakeFeed("chat-of-p1");
    feed.event({ type: "queue_update", steering: ["use bars"], followUp: [] });
    server.stream().push(feed.snapshot());
    const mounted = handle()!.conversation;
    await settled(() => expect(mounted.state.queue.steering).toEqual(["use bars"]));
    server.replyCreate(() => ({ status: 200, body: { ok: true, conversationId: "chat-of-p1" } }));
    const opened = await conversations.open({ id: "chat-of-p1" });
    cleanup.push(() => opened.close());
    await settled(() => expect(opened.state.queue.steering).toEqual(["use bars"]));

    sendReply(false);
    const sent = mounted.send("hello");
    flush();
    expect(mounted.state.queue.host).toEqual(["hello"]);
    expect(opened.state.queue).toEqual({ steering: ["use bars"], followUp: [], host: [] });
    expect(await sent).toEqual({ ok: true, queued: false });
    await settled(() => expect(mounted.state.queue.host).toEqual([]));
    expect(opened.state.queue.host).toEqual([]);
  });

  test("a remount that has not resolved its name yet keeps the followed transcript and its log", async () => {
    slowNames = true;
    bind("dash", "p1");
    const [entry, setEntry] = createSignal<string | undefined>(undefined);
    const [handle, setHandle] = createSignal<ProgramHandle>();
    const host = mount(() => (
      <section>
        <Program name="dash" entry={entry()} ref={setHandle} />
        <CompactChat conversation={handle()?.conversation} />
      </section>
    ));
    await settled(() => expect(transcriptId(host)).toBe(""));
    resolveNames("dash");
    await settled(() => expect(transcriptId(host)).toBe("chat-of-p1"));
    await settled(() => expect(server.subscribed()).toEqual(["chat-of-p1"]));
    const log = host.querySelector("[role='log']");
    const subscriptionRequests = server.subscriptions.length;

    // `entry` remounts the same name: the new mount does not know its program yet.
    setEntry("details");
    flush();
    await Promise.resolve();
    flush();
    expect(transcriptId(host)).toBe("chat-of-p1");
    expect(host.querySelector("[role='log']")).toBe(log);
    resolveNames("dash");
    await Promise.resolve();
    flush();
    expect(transcriptId(host)).toBe("chat-of-p1");
    expect(host.querySelector("[role='log']")).toBe(log);
    expect(server.creates).toHaveLength(1);
    expect(server.subscriptions).toHaveLength(subscriptionRequests);
  });

  test("sends that waited on a refused create are chat sends once the mount learned its program meanwhile", async () => {
    const busy = {
      ok: false as const,
      code: "KST_PROGRAM_GENERATION_REFUSED",
      reason: "busy",
      message: "busy",
    };
    let refused!: (value: typeof busy) => void;
    generate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          refused = resolve;
        }),
    );
    const { handle } = mountWithTranscript({ name: "dash" });
    await settled(() => expect(handle()).toBeDefined());
    const conversation = handle()!.conversation;
    sendReply(true);
    const first = conversation.send("first");
    await settled(() => expect(generate).toHaveBeenCalledTimes(1));
    const second = conversation.send("second");
    // Another tab created the program under this name while this create was refused.
    bind("dash", "dash-9");
    await Promise.resolve();
    refused(busy);
    expect(await first).toEqual({ ok: true, queued: true });
    expect(await second).toEqual({ ok: true, queued: true });
    expect(
      server.commands.map((command) => [command.conversationId, command.request.command]),
    ).toEqual([
      ["chat-of-dash-9", { type: "send", message: "first" }],
      ["chat-of-dash-9", { type: "send", message: "second" }],
    ]);
    expect(generate).toHaveBeenCalledTimes(1);
  });

  test("a cancel during the first send's create runs after it, on the created program's chat", async () => {
    let started!: (value: { ok: true; programId: string; runId: string }) => void;
    generate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          started = resolve;
        }),
    );
    const { handle } = mountWithTranscript({ name: "dash" });
    await settled(() => expect(handle()).toBeDefined());
    const conversation = handle()!.conversation;
    sendReply(true);
    const first = conversation.send("make a dashboard");
    await settled(() => expect(generate).toHaveBeenCalledTimes(1));
    const second = conversation.send("add a chart");
    const cancelled = conversation.cancel();
    await Promise.resolve();
    expect(server.commands).toEqual([]);
    started({ ok: true, programId: "dash-1", runId: "mgr1_1" });
    expect(await first).toEqual({ ok: true, queued: false });
    expect(await second).toEqual({ ok: true, queued: true });
    expect(await cancelled).toEqual({ ok: true });
    expect(
      server.commands.map((command) => [command.conversationId, command.request.command.type]),
    ).toEqual([
      ["chat-of-dash-1", "send"],
      ["chat-of-dash-1", "cancel"],
    ]);
  });

  test("disposal during the first send's create: waiting sends still reach the created program's chat, nothing stays subscribed", async () => {
    let started!: (value: { ok: true; programId: string; runId: string }) => void;
    generate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          started = resolve;
        }),
    );
    const { host, handle } = mountWithTranscript({ name: "dash" });
    await settled(() => expect(transcriptId(host)).toBe(""));
    await settled(() => expect(server.streams).toHaveLength(1));
    const conversation = handle()!.conversation;
    sendReply(true);
    const first = conversation.send("make a dashboard");
    await settled(() => expect(generate).toHaveBeenCalledTimes(1));
    const second = conversation.send("add a chart");
    cleanup.splice(0)[0]!();
    started({ ok: true, programId: "dash-1", runId: "mgr1_1" });
    expect(await first).toEqual({ ok: true, queued: false });
    expect(await second).toEqual({ ok: true, queued: true });
    expect(
      server.commands.map((command) => [command.conversationId, command.request.command]),
    ).toEqual([["chat-of-dash-1", { type: "send", message: "add a chart" }]]);
    // The create pre-subscribed this tab; nothing follows it, so it is released.
    await settled(() =>
      expect(
        server.subscriptions.some((entry) => entry.request.unsubscribe?.includes("chat-of-dash-1")),
      ).toBe(true),
    );
    expect(server.subscribed()).toEqual([]);
  });
});

describe("handle.conversation on an id mount", () => {
  test("follows that program's chat; a refused resolution shows and sends return it", async () => {
    const ended = {
      code: "KST_PROGRAM_ENDED",
      fault: "user",
      message: "KST_PROGRAM_ENDED: the program ended",
      repair: { id: "generate-fresh-program", params: { reason: "restart", programId: "p9" } },
    };
    server.replyCreate(() => ({ status: 409, body: { ok: false, error: ended } }));
    const { host, handle } = mountWithTranscript({ id: "p9" });
    await settled(() =>
      expect(host.querySelector("[data-conversation-error='delivery']")?.textContent).toBe(
        "KST_PROGRAM_ENDED: the program ended",
      ),
    );
    const conversation = handle()!.conversation;
    expect(conversation.state.id).toBeUndefined();
    expect(await conversation.send("hello")).toMatchObject({
      ok: false,
      code: "KST_PROGRAM_ENDED",
      reason: "restart",
    });
    // The read and the send each asked again.
    expect(
      server.createRequests.map((request) =>
        request.kind === "program" ? request.programId : null,
      ),
    ).toEqual(["p9", "p9", "p9"]);
    expect(generate).not.toHaveBeenCalled();
    expect(server.commands).toEqual([]);

    // A program that has its chat: the id is fixed to it and sends are its chat turns.
    server.replyCreate((_id, request) => ({
      status: 200,
      body: {
        ok: true,
        conversationId: `chat-of-${request.kind === "program" ? request.programId : ""}`,
      },
    }));
    const other = mountWithTranscript({ id: "p10" });
    await settled(() => expect(transcriptId(other.host)).toBe("chat-of-p10"));
    sendReply(true);
    expect(await other.handle()!.conversation.send("refine")).toEqual({ ok: true, queued: true });
    expect(await other.handle()!.conversation.cancel()).toEqual({ ok: true });
    expect(
      server.commands.map((command) => [command.conversationId, command.request.command.type]),
    ).toEqual([
      ["chat-of-p10", "send"],
      ["chat-of-p10", "cancel"],
    ]);
  });

  test("a failed lookup is asked again on the next read and when the stream reconnects", async () => {
    const offline = {
      code: "KST_CONVERSATION_REQUEST_FAILED",
      fault: "system",
      message: "KST_CONVERSATION_REQUEST_FAILED: offline",
      repair: { id: "retry-conversation-request", params: { reason: "transport" } },
    };
    server.replyCreate(() => ({ status: 503, body: { ok: false, error: offline } }));
    const read = mountWithTranscript({ id: "p11" });
    await settled(() =>
      expect(read.host.querySelector("[data-conversation-error='delivery']")).not.toBeNull(),
    );
    const reconnect = mountWithTranscript({ id: "p12" });
    await settled(() =>
      expect(reconnect.host.querySelector("[data-conversation-error='delivery']")).not.toBeNull(),
    );
    server.replyCreate((_id, request) => ({
      status: 200,
      body: {
        ok: true,
        conversationId: `chat-of-${request.kind === "program" ? request.programId : ""}`,
      },
    }));

    // The next read asks again.
    expect(read.handle()!.conversation.state.id).toBeUndefined();
    await settled(() => expect(transcriptId(read.host)).toBe("chat-of-p11"));
    expect(read.handle()!.conversation.state.id).toBe("chat-of-p11");
    expect(transcriptId(reconnect.host)).toBe("");

    // A reconnected stream asks again without a read.
    server.stream().end();
    await settled(() => expect(transcriptId(reconnect.host)).toBe("chat-of-p12"));
    expect(
      server.createRequests
        .map((request) => (request.kind === "program" ? request.programId : null))
        .filter((id) => id === "p12"),
    ).toHaveLength(2);
  });

  test("a lookup answered after close releases the create's pre-subscription", async () => {
    channel.connect();
    await settled(() => expect(channel.link().link).toBe("open"));
    const [handle, setHandle] = createSignal<ProgramHandle>();
    mount(() => <Program id="p20" ref={setHandle} />);
    await settled(() => expect(handle()).toBeDefined());
    const conversation = handle()!.conversation;
    expect(conversation.state.id).toBeUndefined();
    conversation.close();
    await settled(() =>
      expect(
        server.subscriptions.some((entry) => entry.request.unsubscribe?.includes("chat-of-p20")),
      ).toBe(true),
    );
    expect(server.createRequests).toEqual([
      { id: server.creates[0], kind: "program", programId: "p20" },
    ]);
  });
});

test("without the page's conversations implementation the state is empty and send refuses KST_CONVERSATION_API_OUTSIDE_BROWSER", async () => {
  delete slot[IMPLEMENTATION];
  // No chat shows it: a chat renders only a conversation from the implementation.
  const [handle, setHandle] = createSignal<ProgramHandle>();
  mount(() => <Program name="dash" ref={setHandle} fallback={<i>empty</i>} />);
  await settled(() => expect(handle()).toBeDefined());
  const conversation = handle()!.conversation;
  expect(conversation.state).toMatchObject({ id: undefined, messages: [], queue: { host: [] } });
  expect(await conversation.send("hello")).toMatchObject({
    ok: false,
    code: "KST_CONVERSATION_API_OUTSIDE_BROWSER",
    reason: "open-conversation-on-client",
    diagnostic: { fault: "user", repair: { id: "open-conversation-on-client", params: {} } },
  });
  expect(await conversation.cancel()).toMatchObject({
    ok: false,
    code: "KST_CONVERSATION_API_OUTSIDE_BROWSER",
  });
  expect(() => conversation.send(" ")).toThrow(TypeError);
  expect(generate).not.toHaveBeenCalled();
});

describe("questions from handle.generate runs", () => {
  const RUN = "mgr1_1";
  function runQuestion(
    placement: "chat" | "dialog" | { readonly name: string },
    questionId = "q1",
  ) {
    const props = encodeOperationResult({ reason: "damaged" });
    if (!props.ok) throw new Error(props.failure.reason);
    return {
      kind: "program" as const,
      questionId,
      toolCallId: `call-${questionId}`,
      sessionId: "chat-of-dash-1",
      programId: "form-1",
      placement,
      propsEncoded: props.encoded,
      runId: RUN,
    };
  }
  const settle = (): void => {
    document.dispatchEvent(
      new CustomEvent("host:program-changed", {
        detail: {
          kind: "program-generation-changed",
          programId: "dash-1",
          runId: RUN,
          status: "settled",
        },
      }),
    );
  };
  const formMounts = () => [...idMounts].filter((row) => row.programId === "form-1");
  afterEach(() => {
    settle();
  });

  /** A named mount whose handle is kept, and the app's placement of `ask`. */
  function app(): {
    readonly host: HTMLElement;
    readonly handle: () => ProgramHandle | undefined;
    readonly ask: () => RunQuestion | undefined;
    readonly setAsk: (ask: RunQuestion) => void;
  } {
    const [handle, setHandle] = createSignal<ProgramHandle>();
    const [ask, setAsk] = createSignal<RunQuestion>();
    const host = mount(() => (
      <section>
        <Program name="dash" ref={setHandle} />
        <Show when={ask()}>
          {(current) => <Program question={current()} fallback={<i>loading</i>} />}
        </Show>
      </section>
    ));
    return { host, handle, ask, setAsk: (value) => setAsk(() => value) };
  }

  async function asked(feed: FakeFeed): Promise<void> {
    await settled(() => expect(server.subscribed()).toEqual(["chat-of-dash-1"]));
    server.stream().push(feed.snapshot());
  }

  test("onAsk places the run's question with <Program question>; it renders nothing once answered elsewhere", async () => {
    const view = app();
    await settled(() => expect(view.handle()).toBeDefined());
    const onAsk = vi.fn(view.setAsk);
    expect(await view.handle()!.generate("a refund form", { onAsk })).toEqual({
      ok: true,
      programId: "dash-1",
      runId: RUN,
    });
    expect(generate.mock.calls[0]![0]).toEqual({
      prompt: "a refund form",
      name: "dash",
      interactive: true,
    });
    const feed = new FakeFeed("chat-of-dash-1");
    feed.action({ type: "question-opened", question: runQuestion("dialog") });
    feed.action({ type: "question-opened", question: runQuestion({ name: "details" }, "q2") });
    await asked(feed);
    await settled(() => expect(formMounts()).toHaveLength(1));
    expect(onAsk).toHaveBeenCalledTimes(1);
    expect(view.ask()).toMatchObject({
      questionId: "q1",
      runId: RUN,
      programId: "form-1",
      placement: "dialog",
    });
    expect(formMounts()[0]!.props).toMatchObject({
      reason: "damaged",
      submit: expect.any(Function),
      cancel: expect.any(Function),
    });
    // The application placed it: the page host opens no modal for it.
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(view.host.querySelectorAll("[data-program-mount]")).toHaveLength(2);

    server
      .stream()
      .push(feed.action({ type: "question-resolved", questionId: "q1", placement: "dialog" }));
    await settled(() => expect(formMounts()).toHaveLength(0));
    expect(view.ask()!.closed()).toBe(true);
    expect(view.host.querySelectorAll("[data-program-mount]")).toHaveLength(1);
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    // Only an object onAsk issued mounts.
    expect(() => RuntimeProgram({ question: { ...view.ask()! } })).toThrow(TypeError);
    expect(() => RuntimeProgram({ question: view.ask(), id: "form-1" })).toThrow(TypeError);
    expect(() => RuntimeProgram({ question: view.ask(), props: { reason: "other" } })).toThrow(
      TypeError,
    );
    expect(() => RuntimeProgram({ question: view.ask(), ref: () => undefined })).toThrow(TypeError);
  });

  test("a second question mount of one question renders nothing while the first is mounted", async () => {
    const [handle, setHandle] = createSignal<ProgramHandle>();
    const [ask, setAsk] = createSignal<RunQuestion>();
    const [firstShown, setFirstShown] = createSignal(true);
    const first = mount(() => (
      <section>
        <Program name="dash" ref={setHandle} />
        <Show when={firstShown() && ask()}>{(current) => <Program question={current()} />}</Show>
      </section>
    ));
    await settled(() => expect(handle()).toBeDefined());
    await handle()!.generate("a refund form", { onAsk: (value) => setAsk(() => value) });
    const feed = new FakeFeed("chat-of-dash-1");
    feed.action({ type: "question-opened", question: runQuestion("dialog") });
    await asked(feed);
    await settled(() => expect(formMounts()).toHaveLength(1));
    const second = mount(() => <Program question={ask()!} />);
    await Promise.resolve();
    flush();
    expect(formMounts()).toHaveLength(1);
    expect(first.querySelectorAll("[data-program-mount]")).toHaveLength(2);
    expect(second.querySelector("[data-program-mount]")).toBeNull();
    // The first is gone: the second shows the form.
    setFirstShown(false);
    await settled(() => expect(second.querySelector("[data-program-mount]")).not.toBeNull());
    expect(first.querySelectorAll("[data-program-mount]")).toHaveLength(1);
    expect(formMounts()).toHaveLength(1);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  test("interactive alone shows the run's question in the page-host modal", async () => {
    const view = app();
    await settled(() => expect(view.handle()).toBeDefined());
    await view.handle()!.generate("a refund form", { interactive: true });
    const feed = new FakeFeed("chat-of-dash-1");
    feed.action({ type: "question-opened", question: runQuestion("chat") });
    await asked(feed);
    await settled(() =>
      expect(document.querySelector("[data-question-dialog='q1']")).not.toBeNull(),
    );
    expect(formMounts()).toHaveLength(1);
    settle();
    await settled(() => expect(document.querySelector("[data-conversation-questions]")).toBeNull());
  });

  test("disposing the calling owner mid-run ends the onAsk claim but keeps the follow: the page host shows the question", async () => {
    const view = app();
    await settled(() => expect(view.handle()).toBeDefined());
    const asks: RunQuestion[] = [];
    let started!: Promise<unknown>;
    const dispose = createRoot((done) => {
      started = view.handle()!.generate("a refund form", { onAsk: (ask) => asks.push(ask) });
      return done;
    });
    await started;
    const feed = new FakeFeed("chat-of-dash-1");
    feed.action({ type: "question-opened", question: runQuestion("dialog") });
    await asked(feed);
    await settled(() => expect(asks).toHaveLength(1));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    dispose();
    await settled(() =>
      expect(document.querySelector("[data-question-dialog='q1']")).not.toBeNull(),
    );
    expect(asks[0]!.closed()).toBe(true);
    expect(server.subscribed()).toEqual(["chat-of-dash-1"]);
  });

  test("disposing the <Program> mount mid-run keeps the follow: the page host shows the question", async () => {
    const [handle, setHandle] = createSignal<ProgramHandle>();
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = render(() => <Program name="dash" ref={setHandle} />, host);
    flush();
    await settled(() => expect(handle()).toBeDefined());
    await handle()!.generate("a refund form", { interactive: true });
    dispose();
    const feed = new FakeFeed("chat-of-dash-1");
    feed.action({ type: "question-opened", question: runQuestion("dialog") });
    await asked(feed);
    await settled(() =>
      expect(document.querySelector("[data-question-dialog='q1']")).not.toBeNull(),
    );
    expect(formMounts()).toHaveLength(1);
    expect(host.querySelector("[data-program-mount]")).toBeNull();
  });

  test("onAsk receives the run's classifier question; <Program question> renders the classifier's form, answers it, and renders nothing once the run stops waiting", async () => {
    const PICK = {
      question: "Which status?",
      state: {},
      form: {
        kind: "pick",
        options: [
          { key: "active", label: "Active" },
          { key: "archived", label: "Archived" },
        ],
      },
    };
    const classifierRecord = (turnId: string) =>
      ({
        type: "message_end",
        message: {
          role: "custom",
          customType: "karst-classifier",
          content: [{ type: "text", text: "Classifier request" }],
          display: true,
          timestamp: 1,
          details: {
            format: 3,
            startedAt: 0,
            turnId,
            mode: "generation",
            route: "classifier-only",
            request: `request ${turnId}`,
            outcome: { next: "pending", summary: "Asked" },
            pending: PICK,
            trace: {},
            runId: RUN,
          },
        },
      }) as never;
    const view = app();
    await settled(() => expect(view.handle()).toBeDefined());
    const onAsk = vi.fn(view.setAsk);
    await view.handle()!.generate("a task tracker", { onAsk });
    const feed = new FakeFeed("chat-of-dash-1");
    feed.event(classifierRecord("classifier_1"));
    feed.action({ type: "classifier-waiting", waiting: { runId: RUN, turnId: "classifier_1" } });
    await asked(feed);
    await settled(() => expect(onAsk).toHaveBeenCalledTimes(1));
    expect(view.ask()).toMatchObject({
      kind: "classifier",
      questionId: "classifier_1",
      runId: RUN,
      placement: "chat",
    });
    expect("programId" in view.ask()!).toBe(false);
    const form = () => view.host.querySelector('[data-classifier-run-question="classifier_1"]');
    await settled(() => expect(form()?.textContent).toContain("Which status?"));
    // No program mounts for it, and no page-host copy.
    expect(formMounts()).toHaveLength(0);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    form()!.querySelector<HTMLInputElement>('input[type="radio"][value="archived"]')!.click();
    form()!
      .querySelector("form")!
      .dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    await settled(() =>
      expect(server.commands.at(-1)).toMatchObject({
        conversationId: "chat-of-dash-1",
        request: {
          command: {
            type: "classifier_answer",
            turnId: "classifier_1",
            answer: { option: "archived" },
          },
        },
      }),
    );
    server.stream().push(feed.action({ type: "classifier-waiting", waiting: null }));
    await settled(() => expect(form()).toBeNull());
    expect(view.ask()!.closed()).toBe(true);

    // The run asks again, then is cancelled while asking: the mount renders nothing and nothing else shows the form.
    server.stream().push(feed.event(classifierRecord("classifier_2")));
    server.stream().push(
      feed.action({
        type: "classifier-waiting",
        waiting: { runId: RUN, turnId: "classifier_2" },
      }),
    );
    await settled(() =>
      expect(
        view.host.querySelector('[data-classifier-run-question="classifier_2"]'),
      ).not.toBeNull(),
    );
    expect(onAsk).toHaveBeenCalledTimes(2);
    server.stream().push(feed.action({ type: "classifier-waiting", waiting: null }));
    document.dispatchEvent(
      new CustomEvent("host:program-changed", {
        detail: {
          kind: "program-generation-changed",
          programId: "dash-1",
          runId: RUN,
          status: "cancelled",
        },
      }),
    );
    await settled(() =>
      expect(view.host.querySelector("[data-classifier-run-question]")).toBeNull(),
    );
    expect(view.ask()!.closed()).toBe(true);
    expect(document.querySelector("[data-classifier-form-turn]")).toBeNull();
  });

  test("a joined create calls no onAsk and follows nothing; the first send's run is interactive without a second follow", async () => {
    const view = app();
    await settled(() => expect(view.handle()).toBeDefined());
    const installed = slot[IMPLEMENTATION] as ConversationsImplementationV1;
    const followRun = vi.fn(installed.followRun);
    slot[IMPLEMENTATION] = { ...installed, followRun };
    generate.mockImplementationOnce(async () => ({
      ok: true,
      programId: "dash-1",
      runId: RUN,
      joined: true,
    }));
    const onAsk = vi.fn();
    expect(await view.handle()!.generate("a refund form", { onAsk })).toMatchObject({
      joined: true,
    });
    expect(followRun).not.toHaveBeenCalled();
    expect(server.createRequests).toEqual([]);

    sendReply(false);
    expect(await view.handle()!.conversation.send("make a refund form")).toEqual({
      ok: true,
      queued: false,
    });
    expect(generate.mock.calls.at(-1)![0]).toEqual({
      prompt: "make a refund form",
      name: "dash",
      interactive: true,
    });
    expect(followRun).not.toHaveBeenCalled();
    expect(onAsk).not.toHaveBeenCalled();
  });
});
