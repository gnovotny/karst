// @vitest-environment jsdom
// A long conversation under the page's reactive journal. The journal hashes every object a signal
// commits within a 4 MiB scratch budget; a conversation's reducer state held in a signal exceeded
// it on every change, and the browser reported KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED for each update (journey 2 live Pi run).
// The app chat (`conversations.open` + `<CompactChat>`) and the panel keep the state
// outside recorded signal values.
import { resolve } from "node:path";

import { render } from "@solidjs/web";
import { createMemo, createSignal, flush, For } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { conversations } from "@karst/client-runtime/conversations";
import { CompactChat } from "@karst/chat/chat";
import { createConversationsChannel, type ConversationsChannel } from "@karst/chat/binding";
import { installApplicationConversations } from "@karst/chat/conversations";
import { HelmPanel, createConversationSelection } from "../src/panel";
import type { HelmState } from "@karst/chat/state";
import {
  FakeFeed,
  USAGE,
  assistantStart,
  fakeHelmServer,
  userMessage,
  type FakeHelmServer,
} from "../../chat/test/helpers/fake-helm-server";

// The kernel journal module, typed by its declaration file: this package typechecks the fork only
// through declarations, since the fork source reads build-time globals.
type KernelJournal = typeof import("../../solid-kernel/types/signals/src/wiring/journal");
const kernelJournal = (await import(
  resolve(import.meta.dirname, "../../solid-kernel/signals/src/wiring/journal.ts")
)) as KernelJournal;
type KernelInstrument = typeof import("../../solid-kernel/types/signals/src/core/instrument");
const kernelInstrument = (await import(
  resolve(import.meta.dirname, "../../solid-kernel/signals/src/core/instrument.ts")
)) as KernelInstrument;
const { installJournal, markReactiveScope, readJournal, resetJournal, wiringInstalled } =
  kernelJournal;
// The served library installs this page-global marker (`@karst/client-compiler`
// `installClientReactiveJournal`); the panel marks its owner through it (`panel/host-scope.ts`).
const HOST_REACTIVE_SCOPE = Symbol.for("karst.reactive-host-scope.v1");

const CLIENT = "pbc1_0123456789abcdef0123456789abcdef";
const IMPLEMENTATION = Symbol.for("karst.conversations.v1");

let server: FakeHelmServer;
let channel: ConversationsChannel;
let diagnostics: { readonly code: string; readonly params: Readonly<Record<string, unknown>> }[];
let journal: { dispose(): void } | undefined;
const cleanup: (() => void)[] = [];

beforeEach(() => {
  server = fakeHelmServer();
  channel = createConversationsChannel({
    fetch: server.fetch,
    clientId: () => CLIENT,
    retry: { initialMs: 1, maxMs: 4 },
  });
  installApplicationConversations({
    channel: () => channel,
    questions: () => ({
      submit: vi.fn(async () => ({ ok: true as const })),
      cancel: vi.fn(async () => undefined),
      fail: vi.fn(async () => undefined),
      skip: vi.fn(async () => undefined),
    }),
    runStatus: () => async () => undefined,
  });
  diagnostics = [];
  // The browser library's configuration (`client-compiler/src/compile/library-bundle.ts`).
  journal = installJournal({
    recordFrameworkIdentities: true,
    limits: {
      closedTransactions: 10_000,
      retainedBytes: 8 * 1024 * 1024,
      activeTransactionBytes: 4 * 1024 * 1024,
      settlingRounds: 100,
    },
    canonicalInspection: {
      ownKeys(value, maximumKeys) {
        const keys = Reflect.ownKeys(value);
        return keys.length <= maximumKeys ? keys : kernelJournal.CANONICAL_BUDGET_EXCEEDED;
      },
      bigintToString(value, maximumCodeUnits) {
        const spelling = String(value);
        return spelling.length <= maximumCodeUnits
          ? spelling
          : kernelJournal.CANONICAL_BUDGET_EXCEEDED;
      },
    },
    emit: (diagnostic) => {
      diagnostics.push(diagnostic);
    },
  });
  Object.defineProperty(globalThis, HOST_REACTIVE_SCOPE, {
    configurable: true,
    value: (owner: object) => markReactiveScope(owner, "host"),
  });
});

afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
  journal?.dispose();
  journal = undefined;
  delete (globalThis as Record<PropertyKey, unknown>)[HOST_REACTIVE_SCOPE];
  channel.close();
  delete (globalThis as Record<PropertyKey, unknown>)[IMPLEMENTATION];
  document.body.replaceChildren();
  sessionStorage.clear();
});

/** A turn of 19 `source_read` calls, each with a 120 000-character result. The state then needs more than the 4 MiB hash scratch even streamed. */
function longConversation(conversationId: string): FakeFeed {
  const feed = new FakeFeed(conversationId);
  feed.event(userMessage("build the dashboard"));
  for (let index = 0; index < 19; index += 1) {
    const call = {
      type: "toolCall" as const,
      id: `t${String(index)}`,
      name: "source_read",
      arguments: { path: `src/f${String(index)}.tsx` },
    };
    feed.event(assistantStart());
    feed.event({
      type: "message_update",
      usage: USAGE,
      assistantMessageEvent: { type: "toolcall_end", contentIndex: 0, toolCall: call },
    });
    feed.event({
      type: "message_end",
      message: {
        role: "assistant",
        content: [call],
        provider: "fake",
        model: "fake-1",
        usage: USAGE,
        stopReason: "toolUse",
        timestamp: 2,
      },
    });
    feed.event({
      type: "tool_execution_start",
      toolName: "source_read",
      toolCallId: call.id,
      args: call.arguments,
    });
    feed.event({
      type: "tool_execution_end",
      toolCallId: call.id,
      toolName: "source_read",
      isError: false,
      result: { content: [{ type: "text", text: "x".repeat(120_000) }] },
    });
  }
  return feed;
}

async function settled(assertion: () => void): Promise<void> {
  await vi.waitFor(() => {
    flush();
    assertion();
  });
}

function mount(element: () => unknown): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  cleanup.push(render(element as never, host));
  flush();
  return host;
}

function overflows(): unknown[] {
  return diagnostics
    .filter((diagnostic) => diagnostic.code === "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED")
    .map((diagnostic) => diagnostic.params);
}

describe("a long conversation under the reactive journal", () => {
  test("its reducer state, committed as a signal value, exceeds the journal's hash budget", () => {
    // Guards the fixture: the state below is large enough to overflow when a signal holds it.
    const state: HelmState = longConversation("probe").state;
    expect(wiringInstalled()).toBe(true);
    const [, setHeld] = createSignal<HelmState | null>(null);
    setHeld(() => state);
    flush();
    expect(overflows()).toEqual([
      expect.objectContaining({
        operation: "commit",
        reason: "value-hash-budget",
        valueKind: "object",
      }),
    ]);
  });

  test("an app chat's transcript and store follow it without journal overflow", async () => {
    const feed = longConversation("chat-1");
    server.replyCreate(() => ({ status: 200, body: { ok: true, conversationId: "chat-1" } }));
    const conversation = await conversations.open({ name: "support" });
    cleanup.push(() => conversation.close());
    // Application code reads the store beside the transcript.
    const host = mount(() => (
      <>
        <CompactChat conversation={conversation} />
        <ol id="app-messages">
          <For each={conversation.state.messages}>{(message) => <li>{message.role}</li>}</For>
        </ol>
        <p id="app-notices">{conversation.state.notices.length}</p>
      </>
    ));
    await settled(() => expect(server.subscribed()).toContain("chat-1"));

    server.stream().push(feed.snapshot());
    await settled(() =>
      expect(host.querySelectorAll('[data-conversation-tool="source_read"]')).toHaveLength(19),
    );
    expect(host.querySelectorAll("#app-messages li")).toHaveLength(20);

    // Every later record changes the state again.
    server.stream().push(
      feed.action({
        type: "notice",
        notice: { kind: "notify", level: "info", message: "still working" },
      }),
    );
    await settled(() => expect(host.querySelector("#app-notices")?.textContent).toBe("1"));
    expect(host.textContent).toContain("still working");
    expect(overflows()).toEqual([]);
  });

  /** One `source_read` call whose ~30 000-character result the MCP result carries three times. */
  function largeToolResult(feed: FakeFeed): { readonly finish: () => void } {
    const text = "x".repeat(30_000);
    const call = {
      type: "toolCall" as const,
      id: "t1",
      name: "source_read",
      arguments: { path: "src/App.tsx" },
    };
    feed.event(userMessage("read it"));
    feed.event(assistantStart());
    feed.event({
      type: "message_end",
      message: {
        role: "assistant",
        content: [call],
        provider: "fake",
        model: "fake-1",
        usage: USAGE,
        stopReason: "toolUse",
        timestamp: 2,
      },
    });
    feed.event({
      type: "tool_execution_start",
      toolName: "source_read",
      toolCallId: "t1",
      args: call.arguments,
    });
    const content = [{ type: "text" as const, text }];
    const details = {
      mcpTool: "source_read",
      result: { content, structuredContent: { rows: [{ path: "src/App.tsx", text }] } },
    };
    return {
      finish() {
        server.stream().push(
          feed.event({
            type: "tool_execution_end",
            toolCallId: "t1",
            toolName: "source_read",
            isError: false,
            result: { content, details },
          }),
        );
        server.stream().push(
          feed.event({
            type: "message_end",
            message: {
              role: "toolResult",
              toolCallId: "t1",
              toolName: "source_read",
              content,
              details,
              isError: false,
              timestamp: 3,
            },
          }),
        );
      },
    };
  }

  // The transcript's `<For keyed={fn}>` gives each message a row signal holding the message
  // object. Before host scopes the panel's rows were journaled as `fw:~signal#N` and hashed: this
  // message overflowed the 4 MiB budget and the page reported a user-fault KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED for host code
  // (Unit J, 2026-10-10). The panel now renders in a host scope.
  test("a message with one large MCP tool result streams without overflow or panel journal records", async () => {
    const feed = new FakeFeed("c1");
    const result = largeToolResult(feed);
    const host = mount(() => (
      <HelmPanel channel={channel} selection={createConversationSelection("c1")} />
    ));
    await settled(() => expect(server.subscribed()).toContain("c1"));
    server.stream().push(feed.snapshot());
    await settled(() => expect(host.querySelectorAll("[data-helm-tool]")).toHaveLength(1));

    resetJournal();
    result.finish();
    await settled(() =>
      expect(host.querySelector('[data-helm-tool][data-status="completed"]')).not.toBeNull(),
    );
    expect(overflows()).toEqual([]);
    expect(readJournal()).toEqual([]);
  });

  test("an authored app beside the streaming panel is still journaled", async () => {
    const feed = new FakeFeed("c1");
    const result = largeToolResult(feed);
    const [count, setCount] = createSignal(0);
    const doubled = createMemo(() => count() * 2);
    const app = mount(() => <p id="app-count">{doubled()}</p>);
    const panel = mount(() => (
      <HelmPanel channel={channel} selection={createConversationSelection("c1")} />
    ));
    await settled(() => expect(server.subscribed()).toContain("c1"));
    server.stream().push(feed.snapshot());
    await settled(() => expect(panel.querySelectorAll("[data-helm-tool]")).toHaveLength(1));

    resetJournal();
    result.finish();
    setCount(1);
    await settled(() =>
      expect(panel.querySelector('[data-helm-tool][data-status="completed"]')).not.toBeNull(),
    );
    expect(app.textContent).toBe("2");
    expect(overflows()).toEqual([]);
    const records = readJournal();
    expect(records.length).toBeGreaterThan(0);
    expect(records.every((record) => record.complete)).toBe(true);
    const cells = records.flatMap((record) => record.commits.map((commit) => commit.cell));
    expect(cells).toContain(kernelInstrument.identityOf(count));
    expect(cells).toContain(kernelInstrument.identityOf(doubled));
  });

  test("the panel shows it without journal overflow", async () => {
    const feed = longConversation("c1");
    const host = mount(() => (
      <HelmPanel channel={channel} selection={createConversationSelection("c1")} />
    ));
    await settled(() => expect(server.subscribed()).toContain("c1"));

    server.stream().push(feed.snapshot());
    await settled(() => expect(host.querySelectorAll("[data-helm-tool]")).toHaveLength(19));
    server.stream().push(
      feed.action({
        type: "notice",
        notice: { kind: "notify", level: "info", message: "still working" },
      }),
    );
    await settled(() => expect(host.textContent).toContain("still working"));
    expect(overflows()).toEqual([]);
  });
});
