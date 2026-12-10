// @vitest-environment jsdom
// A Helm chat's instruction options: the new chat's composer offers the registered options from
// the launch reply, the choice goes out with the create that Send makes and is dropped after it, a
// created chat changes its options until its first message, and the conversation picker names a
// chat's options when they are not the project's.
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import { createConversationsChannel } from "@karst/chat/binding";
import { CONVERSATION_PATHS_V1, type HelmSessionRowV1 } from "@karst/chat/protocol";
import { INSTRUCTION_SET_SHOWN_KEY } from "@karst/chat/route-picker";
import type { SettingsChannel } from "@karst/chat/settings-channel";
import type { SettingsInstructionSetsV1, SettingsRouteV1 } from "@karst/chat/settings-protocol";
import { installCatalogDomShims } from "../../catalog/test/solid-harness";
import { typeInto } from "../../chat/test/helpers/composer-input";
import { FakeFeed, fakeHelmServer } from "../../chat/test/helpers/fake-helm-server";
import { HelmPanel, createConversationSelection } from "../src/panel";
import { rowDetail } from "../src/panel/conversation-rows";

const CLIENT = "pbc1_0123456789abcdef0123456789abcdef";
const TERSE = { id: "terse", description: "Shorter answers." };
const CODER = { id: "coder", description: "Hand-written code.", group: "approach" };
const ASSEMBLER = { id: "assembler", description: "Templates first.", group: "approach" };
const APPROACH = {
  id: "approach",
  title: "Approach",
  none: { title: "Balanced", description: "Both." },
};
/** The registered options: `terse`, and `assembler` and `coder` in group Approach. */
const OPTIONS = { options: [ASSEMBLER, CODER, TERSE], groups: [APPROACH] };
const NONE = { options: [], groups: [] };

let restoreDom: (() => void) | undefined;
beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
  document.body.replaceChildren();
  sessionStorage.clear();
  // The composer store is page-global: a sent message one test left would hide the next one's picker.
  delete (globalThis as Record<symbol, unknown>)[Symbol.for("karst.chat.composer-store.v1")];
});

async function settled(assert: () => void): Promise<void> {
  await vi.waitFor(() => {
    flush();
    assert();
  });
}

/** `sets.current` is what each launch read answers. */
function settingsWith(
  sets: { current: SettingsInstructionSetsV1 },
  route: SettingsRouteV1,
): SettingsChannel {
  return {
    conversation: () => null,
    read: () => Promise.reject(new Error("no settings snapshot in this file")),
    readLaunch: async () => ({
      revision: 1,
      launchSelection: { model: "p/m", reasoning: "low" },
      route,
      classifier: null,
      instructionSets: sets.current,
    }),
    command: () => Promise.reject(new Error("no settings commands in this file")),
    nextLogin: () => Promise.reject(new Error("no login in this file")),
    answer: async () => undefined,
  };
}

function panel(
  instructionSets: SettingsInstructionSetsV1,
  {
    streamOpens = true,
    route = "agent" as SettingsRouteV1,
    setReplied = Promise.resolve() as Promise<void>,
  } = {},
) {
  const sets = { current: instructionSets };
  const server = fakeHelmServer();
  // A stream that never opens leaves the channel unconnected; a set_instruction_set reply waits
  // for `setReplied`.
  const fetch: typeof server.fetch = async (input, init) => {
    if (!streamOpens && input === CONVERSATION_PATHS_V1.events) return new Promise(() => {});
    const response = await server.fetch(input, init);
    if (typeof init.body === "string" && init.body.includes('"set_instruction_set"'))
      await setReplied;
    return response;
  };
  const channel = createConversationsChannel({ fetch, clientId: () => CLIENT });
  const selection = createConversationSelection(null);
  const host = document.createElement("div");
  document.body.append(host);
  const unmount = render(
    () => (
      <HelmPanel channel={channel} selection={selection} settings={settingsWith(sets, route)} />
    ),
    host,
  );
  cleanup.push(() => {
    unmount();
    channel.close();
  });
  const input = () => host.querySelector<HTMLElement>("[data-conversation-input]");
  const trigger = () =>
    host.querySelector<HTMLButtonElement>("[data-conversation-action='instruction-set']");
  // An option's input; "" is a group's empty choice.
  const option = (id: string) =>
    document.querySelector<HTMLInputElement>(
      `[data-conversation-instruction-set-picker] [data-instruction-option='${id}'] input`,
    );
  const shown = () => viewShown(trigger());
  const prompts = () =>
    server.commands.flatMap(({ conversationId, request }) =>
      request.command.type === "prompt" ? [[conversationId, request.command.message]] : [],
    );
  return { server, channel, selection, host, input, trigger, option, sets, prompts, shown };
}

/** The selection the trigger shows, its ids joined with ","; undefined without a trigger. */
function viewShown(trigger: HTMLButtonElement | null): string | undefined {
  return trigger?.getAttribute("data-conversation-instruction-set") ?? undefined;
}

/** Delivers `id`'s hydrated context once the panel subscribed: before that its composer sends nothing. */
async function hydrate(view: ReturnType<typeof panel>, id: string): Promise<FakeFeed> {
  await settled(() => expect(view.server.subscribed()).toContain(id));
  const feed = new FakeFeed(id);
  feed.action({
    type: "hydrate-state",
    state: { sessionId: id, isStreaming: false, isCompacting: false, thinkingLevel: "off" },
  });
  view.server.stream().push(feed.snapshot());
  const delivered = view.channel.subscribe(id);
  try {
    await settled(() => expect(delivered.state()).not.toBeNull());
  } finally {
    delivered.release();
  }
  return feed;
}

describe("the new chat's instruction options picker", () => {
  test("with no registered option the composer shows no picker", async () => {
    const view = panel({ projectDefault: [], ...NONE });
    await settled(() =>
      expect(view.host.querySelector("[data-conversation-action='route']")).not.toBeNull(),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    flush();
    expect(view.trigger()).toBeNull();
  });

  test("on Classifier only the composer shows no picker: instructions shape only the agent", async () => {
    const view = panel({ projectDefault: [], ...OPTIONS }, { route: "classifier-only" });
    await settled(() =>
      expect(
        view.host
          .querySelector("[data-conversation-action='route']")
          ?.getAttribute("data-conversation-route"),
      ).toBe("classifier-only"),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    flush();
    expect(view.trigger()).toBeNull();
  });

  test("shows before the conversations stream connects: a new chat needs only the launch reply", async () => {
    const view = panel({ projectDefault: ["terse"], ...OPTIONS }, { streamOpens: false });
    await settled(() => expect(view.shown()).toBe("terse"));
    expect(view.trigger()!.getAttribute("aria-label")).toBe("Instructions: Balanced · Terse");
  });

  test("shows the project's options; a changed selection goes out with the create Send makes, and is dropped after it", async () => {
    const view = panel({ projectDefault: [], ...OPTIONS });
    await settled(() => expect(view.shown()).toBe(""));
    view.trigger()!.click();
    await settled(() => expect(view.option("terse")).not.toBeNull());
    // The group's empty choice is chosen; the checkbox is off.
    expect(view.option("")!.checked).toBe(true);
    expect(view.option("coder")!.checked).toBe(false);
    expect(view.option("terse")!.checked).toBe(false);
    view.option("terse")!.click();
    await settled(() => expect(view.shown()).toBe("terse"));
    view.option("coder")!.click();
    await settled(() => expect(view.shown()).toBe("coder,terse"));
    // One group's options replace each other.
    view.option("assembler")!.click();
    await settled(() => expect(view.shown()).toBe("assembler,terse"));
    expect(view.option("coder")!.checked).toBe(false);
    expect(view.trigger()!.getAttribute("aria-label")).toBe("Instructions: Assembler · Terse");

    typeInto(view.input()!, "hello");
    view
      .input()!
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    await settled(() => expect(view.selection.current()).toBe("created-1"));
    expect(view.server.createRequests).toEqual([
      { id: expect.any(String), kind: "helm", instructionSet: ["assembler", "terse"] },
    ]);
    await hydrate(view, "created-1");
    await settled(() => expect(view.prompts()).toEqual([["created-1", "hello"]]));
    // A chat with a sent message keeps its options: the picker is gone.
    expect(view.trigger()).toBeNull();

    // The next new chat starts from the project's options again.
    view.selection.select(null);
    await settled(() => expect(view.shown()).toBe(""));
    typeInto(view.input()!, "again");
    view
      .input()!
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    await settled(() => expect(view.selection.current()).toBe("created-2"));
    expect(view.server.createRequests.at(-1)).toEqual({ id: expect.any(String), kind: "helm" });
  });

  test("returning to the project's options holds nothing", async () => {
    const view = panel({ projectDefault: ["coder"], ...OPTIONS });
    await settled(() => expect(view.shown()).toBe("coder"));
    view.trigger()!.click();
    await settled(() => expect(view.option("")).not.toBeNull());
    view.option("")!.click();
    await settled(() => expect(view.shown()).toBe(""));
    view.option("coder")!.click();
    await settled(() => expect(view.shown()).toBe("coder"));
    typeInto(view.input()!, "hello");
    view
      .input()!
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    await settled(() => expect(view.server.createRequests).toHaveLength(1));
    expect(view.server.createRequests[0]).toEqual({ id: expect.any(String), kind: "helm" });
  });
});

describe("a created chat no message was sent in", () => {
  test("keeps the picker on its options; a change sends set_instruction_set, and the first Send hides it", async () => {
    const view = panel({ projectDefault: [], ...OPTIONS });
    await settled(() => expect(view.trigger()).not.toBeNull());
    // Typing in the blank chat creates it.
    typeInto(view.input()!, "hel");
    await settled(() => expect(view.selection.current()).toBe("created-1"));
    await settled(() => expect(view.shown()).toBe(""));
    view.trigger()!.click();
    await settled(() => expect(view.option("terse")).not.toBeNull());
    view.option("terse")!.click();
    await settled(() => expect(view.shown()).toBe("terse"));
    expect(
      view.server.commands
        .filter(({ request }) => request.command.type === "set_instruction_set")
        .map(({ conversationId, request }) => [conversationId, request.command]),
    ).toEqual([["created-1", { type: "set_instruction_set", instructionSet: ["terse"] }]]);
    view
      .input()!
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    // The chat's context has not arrived: the Send waits for it, shown as a start.
    const sendButton = () =>
      view.host.querySelector<HTMLButtonElement>("[data-conversation-action='send']");
    await settled(() => expect(sendButton()?.getAttribute("aria-label")).toBe("Starting…"));
    expect(sendButton()!.getAttribute("aria-busy")).toBe("true");
    expect(view.prompts()).toEqual([]);
    await hydrate(view, "created-1");
    await settled(() => expect(view.prompts()).toEqual([["created-1", "hel"]]));
    await settled(() => expect(sendButton()?.getAttribute("aria-label")).not.toBe("Starting…"));
    await settled(() => expect(view.trigger()).toBeNull());
    expect(view.server.createRequests).toEqual([{ id: expect.any(String), kind: "helm" }]);
  });
});

describe("a created chat's change on its way", () => {
  test("holds the picker until its reply, so a second change starts from the first", async () => {
    let reply!: () => void;
    const view = panel(
      { projectDefault: [], ...OPTIONS },
      { setReplied: new Promise<void>((resolve) => (reply = resolve)) },
    );
    await settled(() => expect(view.trigger()).not.toBeNull());
    typeInto(view.input()!, "hel");
    await settled(() => expect(view.selection.current()).toBe("created-1"));
    view.trigger()!.click();
    await settled(() => expect(view.option("terse")).not.toBeNull());
    view.option("terse")!.click();
    const sets = () =>
      view.server.commands
        .filter(({ request }) => request.command.type === "set_instruction_set")
        .map(({ request }) => request.command);
    await settled(() => expect(sets()).toHaveLength(1));
    // Before the reply every option is disabled: a pick now would start from the old selection.
    await settled(() => expect(view.option("coder")!.disabled).toBe(true));
    expect(view.option("terse")!.disabled).toBe(true);
    view.option("coder")!.click();
    view.option("terse")!.click();
    flush();
    expect(sets()).toHaveLength(1);
    reply();
    await settled(() => expect(view.shown()).toBe("terse"));
    // The popover stays open on the landed selection, its options enabled again.
    await settled(() => expect(view.option("coder")!.disabled).toBe(false));
    view.option("coder")!.click();
    await settled(() =>
      expect(sets()).toEqual([
        { type: "set_instruction_set", instructionSet: ["terse"] },
        { type: "set_instruction_set", instructionSet: ["coder", "terse"] },
      ]),
    );
  });
});

describe("a followed chat's remembered options", () => {
  const remember = (selections: Record<string, readonly string[]>) =>
    sessionStorage.setItem(INSTRUCTION_SET_SHOWN_KEY, JSON.stringify(selections));

  test("show from the first frame, before the stream connects", async () => {
    remember({ "chat-1": ["terse"] });
    const view = panel({ projectDefault: [], ...OPTIONS }, { streamOpens: false });
    view.selection.select("chat-1");
    await settled(() => expect(view.shown()).toBe("terse"));
  });

  test("a stale guess gives way to the chat's options once known: the project's for a chat on them", async () => {
    remember({ "chat-1": ["terse"], "chat-2": [] });
    const view = panel({ projectDefault: [], ...OPTIONS });
    // The row names no options: the chat is on the project's.
    const row: HelmSessionRowV1 = {
      id: "chat-1",
      preview: "",
      created: null,
      modified: null,
      active: false,
      persisted: true,
      policy: { refusedCommands: [] },
    };
    view.server.replyList(() => ({ status: 200, body: { sessions: [row] } }));
    view.selection.select("chat-1");
    await hydrate(view, "chat-1");
    await settled(() => expect(view.shown()).toBe(""));
    await settled(() =>
      expect(JSON.parse(sessionStorage.getItem(INSTRUCTION_SET_SHOWN_KEY)!)).toEqual({
        "chat-1": [],
        "chat-2": [],
      }),
    );
  });
});

describe("the conversation list", () => {
  test("is read again once the selected chat has its first message, so its row names the message", async () => {
    const view = panel({ projectDefault: [], ...NONE });
    view.selection.select("chat-1");
    const feed = await hydrate(view, "chat-1");
    await settled(() => expect(view.server.lists.length).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const before = view.server.lists.length;
    view.server.stream().push(
      feed.event({
        type: "message_end",
        message: { role: "user", content: [{ type: "text", text: "hello" }], timestamp: 1 },
      }),
    );
    await settled(() => expect(view.host.textContent).toContain("hello"));
    await settled(() => expect(view.server.lists.length).toBe(before + 1));
  });
});

describe("a held selection the registry no longer composes", () => {
  test("is dropped when the list is read again, so the next Send creates a chat on the project's options", async () => {
    const view = panel({ projectDefault: [], ...OPTIONS });
    await settled(() => expect(view.trigger()).not.toBeNull());
    view.trigger()!.click();
    await settled(() => expect(view.option("terse")).not.toBeNull());
    view.option("terse")!.click();
    await settled(() => expect(view.shown()).toBe("terse"));
    // The service restarted without `terse`; the new chat shows again and reads the list.
    view.sets.current = { projectDefault: [], options: [CODER], groups: [APPROACH] };
    view.selection.select("elsewhere");
    flush();
    view.selection.select(null);
    await settled(() => expect(view.shown()).toBe(""));
    typeInto(view.input()!, "hello");
    view
      .input()!
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    await settled(() => expect(view.server.createRequests).toHaveLength(1));
    expect(view.server.createRequests[0]).toEqual({ id: expect.any(String), kind: "helm" });
  });
});

describe("a conversation row", () => {
  test("names the chat's instruction options only when they are not the project's", () => {
    const row: HelmSessionRowV1 = {
      id: "chat-1",
      preview: "hello",
      created: null,
      modified: null,
      active: false,
      persisted: true,
      policy: { refusedCommands: [] },
    };
    expect(rowDetail(row, null)).toBe("");
    expect(rowDetail({ ...row, instructionSet: ["coder", "terse"] }, null)).toBe(
      "Instructions Coder · Terse",
    );
    // With the launch reply's groups, as the composer's picker reads them.
    expect(rowDetail({ ...row, instructionSet: ["terse"] }, null, OPTIONS)).toBe(
      "Instructions Balanced · Terse",
    );
    expect(rowDetail({ ...row, instructionSet: [] }, null, OPTIONS)).toBe("Instructions Balanced");
    // An option the reply no longer lists still names the chat's instructions.
    expect(rowDetail({ ...row, instructionSet: ["withdrawn"] }, null, OPTIONS)).toBe(
      "Instructions Balanced · Withdrawn",
    );
    expect(
      rowDetail(
        { ...row, instructionSet: ["terse"], owner: { kind: "program", programId: "dash" } },
        null,
      ),
    ).toBe("Program dash · Instructions Terse");
  });
});
