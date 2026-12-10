// A selected conversation (a reload restores the tab's) loads until its first snapshot arrives: the
// panel shows it as loading, never as a new or empty chat. A transient failure keeps it loading; a
// refusal saying the conversation is not in the project forgets the selection, so the panel shows
// what it shows with none remembered. A chat handoff waits for the snapshot.
import { describe, expect, test, vi } from "vitest";
import { createRoot } from "solid-js";

import {
  createConversationsChannel,
  type ConversationsChannel,
  type ConversationView,
  type HelmCommandFailure,
} from "@karst/chat/binding";
import type { HelmSessionRowV1 } from "@karst/chat/protocol";
import { initialHelmState, type HelmState } from "@karst/chat/state";
import { fakeHelmServer } from "../../chat/test/helpers/fake-helm-server";
import { dockTitle, rowDetail, rowLabel, selectedLabel } from "../src/panel/conversation-rows";
import {
  createConversationSelection,
  handoffAction,
  type ConversationSelection,
} from "../src/panel/selection";
import { useHelmBinding, type HelmBinding } from "../src/panel/use-helm";

const STORED = "0eb0d605-bdff-44fe-a047-1879eb191953";
const OTHER = "6f1c2a41-5d0e-4c55-9a43-1b2f3c4d5e6f";

/** One conversation's delivery, driven by the test. */
interface Delivery {
  state: HelmState | null;
  failure: HelmCommandFailure | null;
  refused: boolean;
  readonly listeners: Set<(streamed: boolean) => void>;
}

function fakeChannel(): {
  readonly channel: ConversationsChannel;
  deliver(conversationId: string, change: Partial<Omit<Delivery, "listeners">>): void;
} {
  const deliveries = new Map<string, Delivery>();
  const delivery = (conversationId: string): Delivery => {
    let entry = deliveries.get(conversationId);
    if (entry === undefined) {
      entry = { state: null, failure: null, refused: false, listeners: new Set() };
      deliveries.set(conversationId, entry);
    }
    return entry;
  };
  const unused = (): never => {
    throw new TypeError("not used by these tests");
  };
  const channel: ConversationsChannel = {
    connect: () => undefined,
    close: () => undefined,
    resume: () => undefined,
    link: () => ({ link: "open", linkFailure: null }),
    onLink: () => () => undefined,
    subscribe(conversationId): ConversationView {
      const entry = delivery(conversationId);
      return {
        conversationId,
        state: () => entry.state,
        cursor: () => null,
        failure: () => entry.failure,
        refused: () => entry.refused,
        onChange(listener) {
          entry.listeners.add(listener);
          return () => entry.listeners.delete(listener);
        },
        release: () => undefined,
      };
    },
    forget: () => undefined,
    command: unused,
    create: unused,
    attachment: unused,
    list: unused,
    subscribeHistory: () => () => undefined,
  };
  return {
    channel,
    deliver(conversationId, change) {
      const entry = delivery(conversationId);
      Object.assign(entry, change);
      for (const listener of [...entry.listeners]) listener(false);
    },
  };
}

function bind(stored: string | null): {
  readonly binding: HelmBinding;
  readonly selection: ConversationSelection;
  readonly deliver: ReturnType<typeof fakeChannel>["deliver"];
  readonly dispose: () => void;
} {
  const { channel, deliver } = fakeChannel();
  const selection = createConversationSelection(stored);
  return createRoot((dispose) => ({
    binding: useHelmBinding(channel, selection),
    selection,
    deliver,
    dispose,
  }));
}

const NOT_IN_PROJECT = {
  code: "KST_HELM_COMMAND_REFUSED",
  fault: "user",
  message: "helm command refused (session-not-found): the conversation is not in this project",
  repair: { id: "list-conversations", params: { reason: "session-not-found" } },
} as const;

const SNAPSHOT: HelmState = { ...initialHelmState, attachment: "browser" };

describe("restoring the stored selection", () => {
  test("the stored conversation is selected at once and loading until its first snapshot", () => {
    const { binding, deliver, dispose } = bind(STORED);
    expect(binding.view()).toMatchObject({ conversationId: STORED, loading: true });
    deliver(STORED, { state: SNAPSHOT });
    expect(binding.view()).toMatchObject({ conversationId: STORED, loading: false });
    expect(binding.state()).toBe(SNAPSHOT);
    dispose();
  });

  test("a retried failure shows while loading continues until the snapshot", () => {
    const timeout: HelmCommandFailure = {
      kind: "transport",
      requestId: null,
      command: "subscribe",
      message: "subscribe request did not answer within 15000 ms",
    };
    const { binding, deliver, dispose } = bind(STORED);
    deliver(STORED, { failure: timeout });
    expect(binding.view()).toMatchObject({ loading: true, conversationFailure: timeout });
    expect(binding.state()).toBe(initialHelmState);
    deliver(STORED, { failure: null, state: SNAPSHOT });
    expect(binding.view()).toMatchObject({ loading: false, conversationFailure: null });
    dispose();
  });

  test("a refusal saying the conversation is gone forgets the selection: a new chat, no failure", () => {
    const gone: HelmCommandFailure = {
      kind: "diagnostic",
      requestId: null,
      command: "subscribe",
      diagnostic: NOT_IN_PROJECT,
    };
    const { binding, selection, deliver, dispose } = bind(STORED);
    deliver(STORED, { failure: gone, refused: true });
    expect(selection.current()).toBeNull();
    expect(binding.view()).toMatchObject({
      conversationId: null,
      loading: false,
      conversationFailure: null,
    });
    expect(binding.state()).toBe(initialHelmState);
    dispose();
  });

  test("a system-fault refusal keeps the selection loading and shows the failure", () => {
    const unreadable: HelmCommandFailure = {
      kind: "diagnostic",
      requestId: null,
      command: "subscribe",
      diagnostic: {
        code: "KST_PROJECT_HOST_OPERATION_FAILED",
        fault: "system",
        message: "project foundation host operation failed",
        repair: { id: "report-system-fault", params: { reason: "session-state-failed" } },
      },
    };
    const { binding, selection, deliver, dispose } = bind(STORED);
    deliver(STORED, { failure: unreadable, refused: false });
    expect(selection.current()).toBe(STORED);
    expect(binding.view()).toMatchObject({
      conversationId: STORED,
      loading: true,
      conversationFailure: unreadable,
    });
    dispose();
  });

  test("a late snapshot of a chat switched away from while it loaded does not reach the view", () => {
    const { binding, deliver, dispose } = bind(STORED);
    binding.select(OTHER);
    deliver(STORED, { state: SNAPSHOT });
    expect(binding.view()).toMatchObject({ conversationId: OTHER, loading: true });
    expect(binding.state()).toBe(initialHelmState);
    dispose();
  });

  test("a new chat is not loading; selecting an undelivered conversation is", () => {
    const { binding, deliver, dispose } = bind(null);
    expect(binding.view()).toMatchObject({ conversationId: null, loading: false });
    binding.select(OTHER);
    expect(binding.view()).toMatchObject({ conversationId: OTHER, loading: true });
    deliver(OTHER, { state: SNAPSHOT });
    expect(binding.view().loading).toBe(false);
    binding.select(null);
    expect(binding.view().loading).toBe(false);
    dispose();
  });
});

describe("a deleted chat on the real channel", () => {
  async function restore(refusal: object) {
    const server = fakeHelmServer();
    server.replySubscriptions(() => ({ status: 404, body: { ok: false, error: refusal } }));
    const channel = createConversationsChannel({
      fetch: server.fetch,
      clientId: () => "pbc1_0123456789abcdef0123456789abcdef",
      retry: { initialMs: 1, maxMs: 4 },
    });
    // The stream is open before the selection subscribes, as when History connected it first: the
    // subscribe goes as a POST, not in the events request.
    channel.connect();
    await vi.waitFor(() => expect(channel.link().link).toBe("open"));
    const selection = createConversationSelection(STORED);
    const { binding, dispose } = createRoot((dispose) => ({
      binding: useHelmBinding(channel, selection),
      dispose,
    }));
    expect(binding.view().loading).toBe(true);
    return {
      server,
      selection,
      binding,
      close: () => {
        dispose();
        channel.close();
      },
    };
  }

  test("a subscribe refused as session-not-found forgets the selection and is not asked again", async () => {
    const { server, selection, binding, close } = await restore(NOT_IN_PROJECT);
    await vi.waitFor(() => expect(selection.current()).toBeNull());
    expect(binding.view()).toMatchObject({
      conversationId: null,
      loading: false,
      conversationFailure: null,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const subscribes = server.subscriptions.filter(
      (entry) => entry.request.subscribe !== undefined,
    );
    expect(subscribes.map((entry) => entry.request)).toEqual([
      { subscribe: [{ conversationId: STORED }] },
    ]);
    close();
  });

  test("another user-fault refusal (the service closing) keeps the selection and is asked again", async () => {
    const closing = {
      code: "KST_HELM_COMMAND_REFUSED",
      fault: "user",
      message: "helm command refused (transition-busy): helm service is closing",
      repair: { id: "retry-after", params: { reason: "transition-busy" } },
    };
    const { server, selection, binding, close } = await restore(closing);
    await vi.waitFor(() => expect(server.subscriptions.length).toBeGreaterThan(1));
    expect(selection.current()).toBe(STORED);
    expect(binding.view()).toMatchObject({
      conversationId: STORED,
      loading: true,
      conversationFailure: { kind: "diagnostic", diagnostic: closing },
    });
    close();
  });
});

describe("a chat handoff", () => {
  test("selects when nothing or an empty chat is selected, waits while the selected chat loads", () => {
    expect(handoffAction({ conversationId: null, loading: false, messageCount: 0 })).toBe("select");
    expect(handoffAction({ conversationId: STORED, loading: true, messageCount: 0 })).toBe("wait");
    // Decided again once the snapshot arrived.
    expect(handoffAction({ conversationId: STORED, loading: false, messageCount: 0 })).toBe(
      "select",
    );
    expect(handoffAction({ conversationId: STORED, loading: false, messageCount: 3 })).toBe("keep");
  });
});

describe("the picker's title", () => {
  const row: HelmSessionRowV1 = {
    id: STORED,
    preview: "",
    created: null,
    modified: null,
    active: false,
    persisted: true,
    policy: { refusedCommands: [] },
    owner: { kind: "application", name: "chat" },
  };

  test("a selection whose row and snapshot have not arrived reads as loading, not as a chat", () => {
    expect(selectedLabel(STORED, [], undefined, true)).toBe("Loading chat…");
    expect(selectedLabel(STORED, [row], undefined, true)).toBe("chat");
    expect(selectedLabel(STORED, [], "named", true)).toBe("named");
  });

  test("only no selection is a new chat; a delivered chat without row or name is the current one", () => {
    expect(selectedLabel(null, [row], undefined, true)).toBe("New chat");
    expect(selectedLabel(STORED, [], undefined, false)).toBe("Current chat");
  });

  test("the dock strip's title leaves out a placeholder, so a loading chat's line is not repeated", () => {
    expect(dockTitle(STORED, [], undefined, true)).toBe("");
    expect(dockTitle(null, [row], undefined, true)).toBe("");
    expect(dockTitle(STORED, [row], undefined, true)).toBe("chat");
    expect(dockTitle(STORED, [], undefined, false)).toBe("Current chat");
  });

  test("a listed chat with no name and no message is a new chat, never its id; its detail is its time", () => {
    const blank: HelmSessionRowV1 = {
      id: STORED,
      preview: "",
      created: null,
      modified: new Date().toISOString(),
      active: true,
      persisted: true,
      policy: { refusedCommands: [] },
    };
    expect(selectedLabel(STORED, [blank], undefined, false)).toBe("New chat");
    expect(rowLabel(blank)).toBe("New chat");
    expect(rowDetail(blank, STORED)).toBe("just now");
  });
});
