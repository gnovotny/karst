// @vitest-environment jsdom
// The route and model pickers on application chats: `<Chat>`
// carries both; a model chosen before Pi started is held in the draft and set once before the
// first send, choosing the start model (the stored conversation's, else the launch model) again
// drops it, and a chat whose program ended does not
// apply it; the pill learns a model's name without the popover opening; Open
// Providers on a page with no Providers panel says where to sign in; a chat opened with a route
// shows it locked and never asks to override it, also before its state arrived; a chat without a
// conversation yet says why there is nothing to choose. The Helm panel's pickers are the
// same parts (`packages/helm/test/composer.test.tsx`).
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createSignal, flush } from "solid-js";

import { installCatalogDomShims } from "../../catalog/test/solid-harness";
import { conversations } from "@karst/client-runtime/conversations";
import { Chat, ChatComposer, ChatRoot, CompactChat } from "../src/chat";
import { ChatProvider, type ChatController } from "../src/chat-controller";
import { createClassifierFormInput } from "../src/classifier-question-form";
import { chatComposerStore, type ChatDraftKey } from "../src/composer-store";
import type { HelmCommandResult } from "../src/binding";
import type { Conversation } from "../src/conversations";
import { ChatModelPicker, modelPillLabel, thinkingLabel } from "../src/model-picker";
import { ChatInstructionSetPicker, ChatRoutePicker, routeTooltipText } from "../src/route-picker";
import type { SettingsChannel } from "../src/settings-channel";
import {
  OPEN_PROVIDERS_EVENT,
  requestOpenProviders,
  SETTINGS_CHANGED_EVENT,
  takeOpenProvidersKarst,
} from "../src/settings-events";
import { initialHelmState } from "../src/state";
import type { SettingsSnapshotV1 } from "../src/settings-protocol";
import { FakeFeed } from "./helpers/fake-helm-server";
import {
  cleanup,
  implementation,
  mount,
  opened,
  server,
  settled,
  useApplicationConversations,
} from "./helpers/application-conversations";
import { typeInto } from "./helpers/composer-input";

useApplicationConversations();
let restoreDom: (() => void) | undefined;
beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());

const SNAPSHOT: SettingsSnapshotV1 = {
  revision: 1,
  generation: "g1",
  providers: [
    { id: "p", label: "Provider", methods: ["api-key"], credential: "saved", kinds: ["agent"] },
  ],
  models: [
    {
      provider: "p",
      id: "m",
      name: "Model M",
      thinkingLevels: ["low", "high"],
    },
  ],
  defaults: {},
  effectiveDefaults: {},
  projectSelection: null,
  launchSelection: { model: "p/default", reasoning: "low" },
  running: { status: "stopped" },
  overrides: { defaultModel: false, thinking: false },
  route: { settings: "ok", requested: null },
  classifier: {
    settings: "ok",
    provider: "typesafe",
    model: "jev-latest",
    models: [],
    nextSteps: false,
    chatTitles: false,
    helpers: false,
    spellCheck: true,
    credential: "none",
  },
};

const settings: SettingsChannel = {
  conversation: () => null,
  read: async () => SNAPSHOT,
  readLaunch: async () => ({
    revision: 1,
    launchSelection: SNAPSHOT.launchSelection,
    route: "agent",
    classifier: null,
    instructionSets: { projectDefault: [], options: [], groups: [] },
  }),
  command: async () => {
    throw new Error("no settings commands in this file");
  },
  nextLogin: async () => {
    throw new Error("no login in this file");
  },
  answer: async () => undefined,
};

function pickers(
  conversation: Conversation,
  channel: SettingsChannel = settings,
  onSignIn?: () => void,
): HTMLElement {
  return mount(() => (
    <ChatRoot conversation={conversation}>
      <ChatComposer
        toolbar={
          <>
            <ChatRoutePicker settings={channel} />
            <ChatModelPicker settings={channel} onSignIn={onSignIn} />
          </>
        }
      />
    </ChatRoot>
  ));
}

/** The service's snapshots always carry a session; one before any shows the initial state. */
function withSession(feed: FakeFeed): FakeFeed {
  feed.state = { ...feed.state, session: { id: feed.conversationId } };
  return feed;
}

const diagnostic = (code: string, message: string) => ({
  code,
  fault: "user" as const,
  message: `${code}: ${message}`,
  repair: { id: "none", params: {} },
});

async function holdModel(host: HTMLElement): Promise<void> {
  await settled(() =>
    expect(trigger(host, "model").getAttribute("aria-label")).toContain("default · Low"),
  );
  trigger(host, "model").click();
  await settled(() =>
    expect(picker("model")?.querySelector("[data-conversation-model='p/m']")).toBeTruthy(),
  );
  picker("model")!.querySelector<HTMLButtonElement>("[data-conversation-model='p/m']")!.click();
  await settled(() =>
    expect(chatComposerStore().get("chat-1").model).toEqual({
      provider: "p",
      modelId: "m",
      thinkingLevel: "low",
    }),
  );
}

async function reconnect(feed: FakeFeed): Promise<void> {
  const streams = server.streams.length;
  server.stream().end();
  await settled(() => expect(server.streams.length).toBeGreaterThan(streams));
  await settled(() => expect(server.subscribed()).toContain(feed.conversationId));
  server.stream().push(feed.snapshot());
  await new Promise((resolve) => setTimeout(resolve, 10));
  flush();
}

const trigger = (host: HTMLElement, action: "route" | "model") =>
  host.querySelector<HTMLButtonElement>(`[data-conversation-action='${action}']`)!;
const picker = (kind: "route" | "model") =>
  document.querySelector<HTMLElement>(`[data-conversation-${kind}-picker]`);
const commands = () => server.commands.map((command) => command.request.command);

function pressEnter(input: HTMLElement): void {
  input.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
  );
  flush();
}

describe("the assemblies", () => {
  test("<Chat> carries the route and model pickers in its composer; <CompactChat> neither", async () => {
    const conversation = await opened(new FakeFeed("chat-1"));
    const full = mount(() => <Chat conversation={conversation} />);
    const compact = mount(() => <CompactChat conversation={conversation} />);
    await settled(() =>
      expect(
        full.querySelector("[data-conversation-composer] [data-conversation-action='route']"),
      ).not.toBeNull(),
    );
    expect(
      full.querySelector("[data-conversation-composer] [data-conversation-action='model']"),
    ).not.toBeNull();
    await settled(() => expect(compact.querySelector("[data-conversation-input]")).not.toBeNull());
    expect(
      compact.querySelector(
        "[data-conversation-action='route'], [data-conversation-action='model']",
      ),
    ).toBeNull();
  });

  test("an application chat offers no instruction options, however many are registered", async () => {
    const conversation = await opened(new FakeFeed("chat-1"));
    const host = mount(() => (
      <ChatRoot conversation={conversation}>
        <ChatComposer
          toolbar={
            <ChatInstructionSetPicker
              settings={{
                ...settings,
                readLaunch: async () => ({
                  ...(await settings.readLaunch()),
                  instructionSets: {
                    projectDefault: [],
                    options: [{ id: "terse", description: "terse" }],
                    groups: [],
                  },
                }),
              }}
            />
          }
        />
      </ChatRoot>
    ));
    await settled(() => expect(host.querySelector("[data-conversation-input]")).not.toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 20));
    flush();
    expect(host.querySelector("[data-conversation-action='instruction-set']")).toBeNull();
  });
});

describe("the model picker", () => {
  test("the list is read on the first open and again only after a change, kept rows showing meanwhile", async () => {
    // A popover that grows after it opened covers its trigger for a frame: the row under the
    // pointer then keeps its hover. So an open without rows waits for them.
    const reads: (() => void)[] = [];
    const channel: SettingsChannel = {
      ...settings,
      read: () => new Promise((resolve) => reads.push(() => resolve(SNAPSHOT))),
    };
    const conversation = await opened(new FakeFeed("chat-1"));
    const host = pickers(conversation, channel);
    await settled(() =>
      expect(trigger(host, "model").getAttribute("aria-label")).toContain("default · Low"),
    );
    const rowOf = () => picker("model")?.querySelector("[data-conversation-model='p/m']");
    const toggle = async (open: boolean) => {
      trigger(host, "model").click();
      flush();
      if (!open) await settled(() => expect(picker("model")).toBeNull());
    };
    const before = reads.length;
    await toggle(true);
    expect(picker("model")).toBeNull();
    await settled(() => expect(reads.length).toBe(before + 1));
    reads.at(-1)!();
    await settled(() => expect(rowOf()).toBeTruthy());
    await toggle(false);
    // Nothing changed: the reopen shows the rows and reads nothing.
    await toggle(true);
    expect(rowOf()).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(reads.length).toBe(before + 1);
    // A settings change while open reads again in place, without "Fetching models…".
    document.dispatchEvent(new Event(SETTINGS_CHANGED_EVENT));
    await settled(() => expect(reads.length).toBeGreaterThan(before + 1));
    expect(rowOf()).toBeTruthy();
    expect(picker("model")!.textContent).not.toContain("Fetching models");
    for (const resolve of reads.splice(before)) resolve();
    await toggle(false);
    // A change while closed: the next open shows the kept rows at once and reads again.
    const settledReads = reads.length;
    document.dispatchEvent(new Event(SETTINGS_CHANGED_EVENT));
    await toggle(true);
    expect(rowOf()).toBeTruthy();
    await settled(() => expect(reads.length).toBeGreaterThan(settledReads));
    for (const resolve of reads.splice(0)) resolve();
  });

  test("its label is the model's name and its thinking level, with no level while loading, unavailable or at off", () => {
    const names = { "p/m": "Opus" };
    expect([
      modelPillLabel({ provider: "p", id: "m", thinking: "high" }, names),
      modelPillLabel({ provider: "p", id: "other", thinking: "low" }, names),
      modelPillLabel({ provider: "p", id: "m", thinking: "off" }, names),
      modelPillLabel("unavailable", names),
      modelPillLabel(null, names),
    ]).toEqual([
      { name: "Opus", level: "high" },
      { name: "other", level: "low" },
      { name: "Opus", level: null },
      { name: "Default model unavailable", level: null },
      { name: "", level: null },
    ]);
  });
  test("thinking levels read capitalised in the popover and short in the pill", () => {
    const levels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
    expect(levels.map((level) => thinkingLabel(level))).toEqual([
      "Off",
      "Minimal",
      "Low",
      "Medium",
      "High",
      "Extra high",
      "Max",
    ]);
    expect(levels.map((level) => thinkingLabel(level, true))).toEqual([
      "Off",
      "Min",
      "Low",
      "Med",
      "High",
      "X-High",
      "Max",
    ]);
    expect(thinkingLabel("unknown")).toBe("unknown");
  });
  test("a model chosen before Pi started is held, set once before the first send, then leaves the draft; a refused set sends nothing", async () => {
    const conversation = await opened(new FakeFeed("chat-1"));
    const host = pickers(conversation);
    await settled(() =>
      expect(trigger(host, "model").getAttribute("aria-label")).toContain("default · Low"),
    );
    trigger(host, "model").click();
    await settled(() =>
      expect(picker("model")?.querySelector("[data-conversation-model='p/m']")).toBeTruthy(),
    );
    picker("model")!.querySelector<HTMLButtonElement>("[data-conversation-model='p/m']")!.click();
    await settled(() =>
      expect(chatComposerStore().get("chat-1").model).toEqual({
        provider: "p",
        modelId: "m",
        thinkingLevel: "low",
      }),
    );
    expect(picker("model")?.querySelector("[data-conversation-model-held]")?.textContent).toBe(
      "Applies to this chat when it starts.",
    );
    expect(trigger(host, "model").getAttribute("aria-label")).toContain("Model M · Low");
    expect(commands()).toEqual([]);

    const input = host.querySelector<HTMLElement>("[data-conversation-input]")!;
    const refused = {
      code: "KST_ATTACHMENT_ENTRY_NOT_EXPORTED",
      fault: "user",
      message: "KST_ATTACHMENT_ENTRY_NOT_EXPORTED: the model is not enabled",
      repair: { id: "choose-enabled-model", params: {} },
    };
    server.reply((request) =>
      request.command.type === "set_model"
        ? {
            status: 409,
            body: {
              id: request.id,
              ok: false,
              failure: { kind: "diagnostic", diagnostic: refused },
            },
          }
        : { status: 200, body: { id: request.id, ok: true, command: request.command.type } },
    );
    typeInto(input, "first");
    pressEnter(input);
    await settled(() =>
      expect(host.querySelector("[data-conversation-error='send']")?.textContent).toBe(
        "KST_ATTACHMENT_ENTRY_NOT_EXPORTED: the model is not enabled",
      ),
    );
    expect(commands().map((command) => command.type)).toEqual(["start", "set_model"]);
    expect(chatComposerStore().get("chat-1")).toMatchObject({
      text: "first",
      pending: [],
      model: { modelId: "m" },
    });

    server.reply((request) => ({
      status: 200,
      body: {
        id: request.id,
        ok: true,
        command: request.command.type,
        ...(request.command.type === "send" ? { data: { queued: false } } : {}),
      },
    }));
    pressEnter(input);
    await settled(() => expect(commands()).toHaveLength(6));
    expect(commands().slice(2)).toEqual([
      { type: "start" },
      { type: "set_model", provider: "p", modelId: "m" },
      { type: "set_thinking_level", level: "low" },
      { type: "send", message: "first", whileRunning: "steer" },
    ]);
    await settled(() =>
      expect(chatComposerStore().get("chat-1")).toMatchObject({ text: "", pending: [] }),
    );
    expect(chatComposerStore().get("chat-1").model).toBeUndefined();
    typeInto(input, "second");
    pressEnter(input);
    await settled(() => expect(commands()).toHaveLength(7));
    expect(commands().at(-1)).toEqual({ type: "send", message: "second", whileRunning: "steer" });
  });

  test("with nothing held the launch model shows chosen; choosing it again, or its own level, drops the held model", async () => {
    const conversation = await opened(new FakeFeed("chat-1"));
    const host = pickers(conversation);
    await settled(() =>
      expect(trigger(host, "model").getAttribute("aria-label")).toContain("default · Low"),
    );
    trigger(host, "model").click();
    const row = (id: string) =>
      picker("model")?.querySelector<HTMLButtonElement>(`[data-conversation-model='p/${id}']`);
    await settled(() => expect(row("default")?.getAttribute("aria-pressed")).toBe("true"));
    // Rows name their provider by its label; levels read capitalised (an uncatalogued launch model
    // offers only its own).
    expect(row("m")?.textContent).toBe("Model MProvider");
    expect(
      [...picker("model")!.querySelectorAll("[data-conversation-thinking]")].map(
        (item) => item.textContent,
      ),
    ).toEqual(["Low"]);
    expect(picker("model")!.querySelector("[data-conversation-model-default]")).toBeNull();

    // A level of the launch model other than its own holds the launch model at that level.
    picker("model")!.querySelector<HTMLButtonElement>("[data-conversation-thinking]")!.click();
    flush();
    row("m")!.click();
    await settled(() =>
      expect(chatComposerStore().get("chat-1").model).toEqual({
        provider: "p",
        modelId: "m",
        thinkingLevel: "low",
      }),
    );
    expect(row("default")!.getAttribute("aria-pressed")).toBe("false");
    picker("model")!
      .querySelector<HTMLButtonElement>("[data-conversation-thinking='high']")!
      .click();
    await settled(() =>
      expect(chatComposerStore().get("chat-1").model?.thinkingLevel).toBe("high"),
    );

    row("default")!.click();
    await settled(() => expect(chatComposerStore().get("chat-1").model).toBeUndefined());
    expect(row("default")!.getAttribute("aria-pressed")).toBe("true");
    expect(picker("model")!.querySelector("[data-conversation-model-held]")).toBeNull();
    expect(trigger(host, "model").getAttribute("aria-label")).toContain("default · Low");
    server.reply((request) => ({
      status: 200,
      body: { id: request.id, ok: true, command: request.command.type, data: { queued: false } },
    }));
    const input = host.querySelector<HTMLElement>("[data-conversation-input]")!;
    typeInto(input, "hello");
    pressEnter(input);
    await settled(() =>
      expect(commands()).toEqual([{ type: "send", message: "hello", whileRunning: "steer" }]),
    );
  });

  test("before Pi, a stored conversation's own model and level show chosen; choosing it again drops the held model", async () => {
    const feed = new FakeFeed("chat-1");
    // The idle snapshot of a stored conversation carries the model and level its file records.
    feed.state = { ...feed.state, model: { provider: "p", id: "m", thinking: "high" } };
    const conversation = await opened(feed);
    const host = pickers(conversation);
    await settled(() => expect(trigger(host, "model").getAttribute("title")).toBe("p/m · High"));
    trigger(host, "model").click();
    const row = (id: string) =>
      picker("model")?.querySelector<HTMLButtonElement>(`[data-conversation-model='p/${id}']`);
    await settled(() => expect(row("m")?.getAttribute("aria-pressed")).toBe("true"));
    // The launch model is another model here: choosing it holds it.
    row("default")!.click();
    await settled(() =>
      expect(chatComposerStore().get("chat-1").model).toMatchObject({ modelId: "default" }),
    );
    row("m")!.click();
    await settled(() => expect(chatComposerStore().get("chat-1").model).toBeUndefined());
    expect(trigger(host, "model").getAttribute("title")).toBe("p/m · High");
  });

  test("the launch model at a level other than its own is held; its own level drops it again", async () => {
    const channel: SettingsChannel = {
      ...settings,
      read: async () => ({
        ...SNAPSHOT,
        models: [
          ...SNAPSHOT.models,
          {
            provider: "p",
            id: "default",
            name: "Default D",
            thinkingLevels: ["low", "high"],
          },
        ],
      }),
    };
    const conversation = await opened(new FakeFeed("chat-1"));
    const host = pickers(conversation, channel);
    await settled(() =>
      expect(trigger(host, "model").getAttribute("aria-label")).toContain("· Low"),
    );
    trigger(host, "model").click();
    const level = (name: string) =>
      picker("model")?.querySelector<HTMLButtonElement>(`[data-conversation-thinking='${name}']`);
    await settled(() => expect(level("high")).toBeTruthy());
    level("high")!.click();
    await settled(() =>
      expect(chatComposerStore().get("chat-1").model).toEqual({
        provider: "p",
        modelId: "default",
        thinkingLevel: "high",
      }),
    );
    level("low")!.click();
    await settled(() => expect(chatComposerStore().get("chat-1").model).toBeUndefined());
  });

  test("a chat whose state says its program ended does not start Pi for its held model; it shows why", async () => {
    const feed = new FakeFeed("chat-1");
    feed.action({
      type: "notice",
      notice: {
        kind: "command-refused",
        requestId: "r-1",
        diagnostic: diagnostic("KST_PROGRAM_ENDED", "the program ended"),
      },
    });
    const conversation = await opened(feed);
    const host = pickers(conversation);
    await holdModel(host);
    const input = host.querySelector<HTMLElement>("[data-conversation-input]")!;
    typeInto(input, "hello");
    pressEnter(input);
    await settled(() =>
      expect(host.querySelector("[data-conversation-error='send']")?.textContent).toBe(
        "KST_PROGRAM_ENDED: the program ended",
      ),
    );
    expect(commands()).toEqual([]);
    expect(chatComposerStore().get("chat-1")).toMatchObject({
      text: "hello",
      model: { modelId: "m" },
    });
  });

  test("a draft key that changes while its held model is set leaves both drafts as they were and shows no error", async () => {
    const store = chatComposerStore();
    const model = { provider: "p", modelId: "m", thinkingLevel: "low" } as const;
    store.update("chat-a", () => ({ text: "for a", pending: [], failed: [], model }));
    const [key, setKey] = createSignal<ChatDraftKey>("chat-a", { ownedWrite: true });
    const sent: string[] = [];
    let started!: () => void;
    const command = (next: { readonly type: string }): Promise<HelmCommandResult> => {
      sent.push(next.type);
      const ok = {
        ok: true,
        response: { id: "r", ok: true, command: next.type },
      } as unknown as HelmCommandResult;
      return next.type === "start"
        ? new Promise((resolve) => {
            started = () => resolve(ok);
          })
        : Promise.resolve(ok);
    };
    const submit = vi.fn<ChatController["submit"]>(async () => ({ ok: true, queued: false }));
    const controller: ChatController = {
      log: () => undefined,
      conversationId: () => "chat-a",
      connected: () => true,
      unresolved: () => null,
      state: () => initialHelmState,
      queue: () => initialHelmState.queue,
      closed: () => false,
      draftKey: key,
      stoppable: () => false,
      submit,
      stop: async () => ({ ok: true }),
      command: command as ChatController["command"],
      classifierInput: createClassifierFormInput(),
    };
    const host = mount(() => (
      <ChatProvider controller={controller}>
        <ChatComposer />
      </ChatProvider>
    ));
    host.querySelector<HTMLButtonElement>("[data-conversation-action='send']")!.click();
    await settled(() => expect(sent).toEqual(["start"]));
    setKey("chat-b");
    flush();
    started();
    await new Promise((resolve) => setTimeout(resolve, 5));
    flush();
    expect(sent).toEqual(["start"]);
    expect(submit).not.toHaveBeenCalled();
    expect(host.querySelector("[data-conversation-error='send']")).toBeNull();
    expect(store.get("chat-a")).toMatchObject({ text: "for a", pending: [], model });
    expect(store.get("chat-b")).toMatchObject({ text: "", pending: [] });
    expect(store.get("chat-b").model).toBeUndefined();
  });

  test("Open Providers keeps the popover open with the reason when nothing on the page opens the panel; a page with one closes it", async () => {
    const conversation = await opened(new FakeFeed("chat-1"));
    const host = pickers(conversation, {
      ...settings,
      read: async () => ({ ...SNAPSHOT, models: [] }),
    });
    await settled(() =>
      expect(trigger(host, "model").getAttribute("aria-label")).toContain("default · Low"),
    );
    trigger(host, "model").click();
    await settled(() =>
      expect(
        picker("model")?.querySelector("[data-conversation-action='open-providers']"),
      ).toBeTruthy(),
    );
    picker("model")!
      .querySelector<HTMLButtonElement>("[data-conversation-action='open-providers']")!
      .click();
    flush();
    expect(
      picker("model")?.querySelector("[data-conversation-model-reason='no-providers']")
        ?.textContent,
    ).toBe("Sign in to a provider in Studio's AI tab.");

    const opens = vi.fn((event: Event) => {
      event.preventDefault();
    });
    document.addEventListener(OPEN_PROVIDERS_EVENT, opens);
    cleanup.push(() => document.removeEventListener(OPEN_PROVIDERS_EVENT, opens));
    picker("model")!
      .querySelector<HTMLButtonElement>("[data-conversation-action='open-providers']")!
      .click();
    await settled(() => expect(picker("model")).toBeNull());
    expect(opens).toHaveBeenCalledOnce();
    expect(takeOpenProvidersKarst()).toBe(false);
  });

  test("a Karst keys open request waits for the Providers panel, once, and only when something opened it", () => {
    // Nothing on the page opens the panel: no request is left for a later mount.
    expect(requestOpenProviders({ karst: true })).toBe(false);
    expect(takeOpenProvidersKarst()).toBe(false);

    const open = (event: Event): void => event.preventDefault();
    document.addEventListener(OPEN_PROVIDERS_EVENT, open);
    cleanup.push(() => document.removeEventListener(OPEN_PROVIDERS_EVENT, open));
    // The shell opens the tab; the panel mounts after the event and takes the request then.
    expect(requestOpenProviders({ karst: true })).toBe(true);
    expect(takeOpenProvidersKarst()).toBe(true);
    expect(takeOpenProvidersKarst()).toBe(false);
    // A plain request replaces one not yet taken.
    requestOpenProviders({ karst: true });
    requestOpenProviders();
    expect(takeOpenProvidersKarst()).toBe(false);
  });

  test("a host that signs in itself gets Sign in in the empty list, which closes the popover and calls it", async () => {
    const conversation = await opened(new FakeFeed("chat-1"));
    const signIn = vi.fn();
    const host = pickers(
      conversation,
      { ...settings, read: async () => ({ ...SNAPSHOT, models: [] }) },
      signIn,
    );
    await settled(() =>
      expect(trigger(host, "model").getAttribute("aria-label")).toContain("default · Low"),
    );
    trigger(host, "model").click();
    await settled(() =>
      expect(picker("model")?.querySelector("[data-conversation-action='sign-in']")).toBeTruthy(),
    );
    expect(
      picker("model")!.querySelector("[data-conversation-action='open-providers']"),
    ).toBeNull();
    picker("model")!
      .querySelector<HTMLButtonElement>("[data-conversation-action='sign-in']")!
      .click();
    await settled(() => expect(picker("model")).toBeNull());
    expect(signIn).toHaveBeenCalledOnce();
  });

  test("the pill names a running chat's model without the popover: Pi's models are asked once", async () => {
    const feed = withSession(new FakeFeed("chat-1"));
    feed.state = {
      ...feed.state,
      attachment: "browser",
      model: { provider: "p", id: "running", thinking: "high" },
    };
    server.reply((request) => ({
      status: 200,
      body: {
        id: request.id,
        ok: true,
        command: request.command.type,
        data: { models: [{ provider: "p", id: "running", name: "Running R" }] },
      },
    }));
    const conversation = await opened(feed);
    const host = pickers(conversation);
    await settled(() =>
      expect(trigger(host, "model").getAttribute("aria-label")).toContain("Running R · High"),
    );
    expect(commands().filter((command) => command.type === "get_available_models")).toHaveLength(1);
  });

  test("an open popover stays open through state changes while Pi is attached; a changed attachment closes it", async () => {
    const feed = withSession(new FakeFeed("chat-1"));
    feed.state = {
      ...feed.state,
      attachment: "browser",
      model: { provider: "p", id: "running", thinking: "low" },
    };
    server.reply((request) => ({
      status: 200,
      body: {
        id: request.id,
        ok: true,
        command: request.command.type,
        data:
          request.command.type === "get_available_thinking_levels"
            ? { levels: ["low", "high"] }
            : { models: [{ provider: "p", id: "running", name: "Running R" }] },
      },
    }));
    const conversation = await opened(feed);
    const host = pickers(conversation);
    trigger(host, "model").click();
    await settled(() =>
      expect(picker("model")?.querySelector("[data-conversation-model='p/running']")).toBeTruthy(),
    );
    // Any action changes the chat's state; only the attachment's own change is the list's source.
    server
      .stream()
      .push(feed.action({ type: "route-updated", requested: "agent", effective: null }));
    server.stream().push(feed.action({ type: "attachment", attachment: "browser" }));
    await settled(() =>
      expect(trigger(host, "route").getAttribute("aria-label")).toContain("Agent"),
    );
    expect(picker("model")).not.toBeNull();
    server.stream().push(feed.action({ type: "attachment", attachment: "none" }));
    await settled(() => expect(picker("model")).toBeNull());
  });

  test("before Pi, the pill learns the launch model's name from the catalogue once the page is idle; every composer's pill shows it", async () => {
    const idle = vi.fn((run: () => void) => {
      queueMicrotask(run);
      return 1;
    });
    vi.stubGlobal("requestIdleCallback", idle);
    cleanup.push(() => vi.unstubAllGlobals());
    const read = vi.fn(async () => ({
      ...SNAPSHOT,
      launchSelection: { model: "p/fresh", reasoning: "high" },
      models: [
        {
          provider: "p",
          id: "fresh",
          name: "Fresh F",
          thinkingLevels: ["high"],
        },
      ],
    }));
    const conversation = await opened(new FakeFeed("chat-1"));
    const channel: SettingsChannel = {
      ...settings,
      read,
      readLaunch: async () => ({
        revision: 1,
        launchSelection: { model: "p/fresh", reasoning: "high" },
        route: "agent",
        classifier: null,
        instructionSets: { projectDefault: [], options: [], groups: [] },
      }),
    };
    // Helm's panel and dock each mount a composer: the page reads the catalogue once, and the
    // name it learns shows in both pills.
    const host = pickers(conversation, channel);
    const dock = pickers(conversation, channel);
    for (const shown of [host, dock])
      await settled(() =>
        expect(trigger(shown, "model").getAttribute("aria-label")).toContain("Fresh F · High"),
      );
    expect(idle).toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe("the model picker's classifier", () => {
  const CLASSIFIER_SNAPSHOT: SettingsSnapshotV1 = {
    ...SNAPSHOT,
    providers: [
      ...SNAPSHOT.providers,
      {
        id: "typesafe",
        label: "TypeSafe",
        methods: ["api-key"],
        credential: "saved",
        kinds: ["classifier"],
      },
      {
        id: "openrouter",
        label: "OpenRouter",
        methods: ["api-key"],
        credential: "saved",
        kinds: ["classifier"],
      },
    ],
    classifier: {
      ...SNAPSHOT.classifier,
      provider: "typesafe",
      model: "jev-latest",
      models: [
        { provider: "typesafe", id: "jev-latest", name: "Jev (TypeSafe)" },
        { provider: "openrouter", id: "typesafe/jev-1.13", name: "Jev 1.13" },
      ],
      credential: "configured",
    },
  };
  function classifierChannel(route: "classifier-then-agent" | "classifier-only") {
    const sent: unknown[] = [];
    const channel: SettingsChannel = {
      ...settings,
      read: async () => CLASSIFIER_SNAPSHOT,
      readLaunch: async () => ({
        ...(await settings.readLaunch()),
        route,
        classifier: { provider: "typesafe", model: "jev-latest" },
      }),
      command: async (command) => {
        sent.push(command);
        return { revision: 1, id: command.id, ok: true, status: "saved" };
      },
    };
    return { channel, sent };
  }
  async function onRoute(route: "classifier-then-agent" | "classifier-only", id: string) {
    const feed = withSession(new FakeFeed(id));
    feed.action({ type: "route-updated", requested: route, effective: null });
    const { channel, sent } = classifierChannel(route);
    const host = pickers(await opened(feed), channel);
    await settled(() =>
      expect(trigger(host, "route").getAttribute("data-conversation-route")).toBe(route),
    );
    return { host, sent };
  }
  const classifierRow = (id: string) =>
    picker("model")?.querySelector<HTMLButtonElement>(
      `[data-conversation-classifier-model='${id}']`,
    );

  test("off the Agent route a Classifier section follows the agent's list; a pick saves the project's classifier model", async () => {
    const { host, sent } = await onRoute("classifier-then-agent", "chat-1");
    await settled(() =>
      expect(trigger(host, "model").getAttribute("aria-label")).toContain(
        "change model and thinking",
      ),
    );
    trigger(host, "model").click();
    await settled(() => expect(classifierRow("openrouter/typesafe/jev-1.13")).toBeTruthy());
    expect(picker("model")!.querySelector("[data-conversation-model='p/m']")).toBeTruthy();
    expect(classifierRow("typesafe/jev-latest")!.getAttribute("aria-pressed")).toBe("true");
    // Choosing the saved model again saves nothing.
    classifierRow("typesafe/jev-latest")!.click();
    flush();
    expect(sent).toEqual([]);
    const changes: Event[] = [];
    const listen = (event: Event) => changes.push(event);
    document.addEventListener(SETTINGS_CHANGED_EVENT, listen);
    try {
      classifierRow("openrouter/typesafe/jev-1.13")!.click();
      await settled(() => expect(sent).toHaveLength(1));
      expect(sent[0]).toMatchObject({
        op: "save-classifier",
        expectedGeneration: "g1",
        provider: "openrouter",
        model: "typesafe/jev-1.13",
        helpers: false,
        spellCheck: true,
        nextSteps: false,
        chatTitles: false,
      });
      await settled(() => expect(changes).toHaveLength(1));
    } finally {
      document.removeEventListener(SETTINGS_CHANGED_EVENT, listen);
    }
    expect(commands()).not.toContainEqual({ type: "classifier_route", route: expect.anything() });
  });

  test("on Classifier only the pill names the classifier model and the popover holds only its section", async () => {
    const { host } = await onRoute("classifier-only", "chat-2");
    await settled(() =>
      expect(trigger(host, "model").getAttribute("title")).toBe("typesafe/jev-latest"),
    );
    expect(trigger(host, "model").getAttribute("aria-label")).toContain("change classifier model");
    trigger(host, "model").click();
    await settled(() => expect(classifierRow("typesafe/jev-latest")).toBeTruthy());
    expect(picker("model")!.querySelector("[data-conversation-models]")).toBeNull();
    expect(picker("model")!.querySelector("[data-conversation-thinking]")).toBeNull();
    await settled(() => expect(trigger(host, "model").textContent).toContain("Jev (TypeSafe)"));
  });

  test("on Agent there is no Classifier section, though a classifier is configured", async () => {
    const feed = withSession(new FakeFeed("chat-3"));
    feed.action({ type: "route-updated", requested: "agent", effective: null });
    const { channel } = classifierChannel("classifier-then-agent");
    const host = pickers(await opened(feed), channel);
    await settled(() =>
      expect(trigger(host, "route").getAttribute("data-conversation-route")).toBe("agent"),
    );
    trigger(host, "model").click();
    await settled(() =>
      expect(picker("model")?.querySelector("[data-conversation-model='p/m']")).toBeTruthy(),
    );
    expect(picker("model")!.querySelector("[data-conversation-classifier-models]")).toBeNull();
  });
});

describe("the route picker", () => {
  test("its tooltip names the route and whether the application fixed it", () => {
    expect([
      routeTooltipText(null, false),
      routeTooltipText("classifier-then-agent", false),
      routeTooltipText("agent", true),
    ]).toEqual(["Route", "Classifier, then agent", "Agent · set by the application"]);
  });

  test("a chat opened with a route shows it locked with the reason and never asks classifier_route, also on a settings change and a reconnect", async () => {
    const feed = withSession(new FakeFeed("chat-1"));
    feed.action({ type: "route-updated", requested: "agent", effective: null, fixed: true });
    const conversation = await opened(feed);
    const host = pickers(conversation);
    await settled(() =>
      expect(trigger(host, "route").getAttribute("aria-label")).toBe(
        "Agent, set by the application",
      ),
    );
    trigger(host, "route").click();
    await settled(() => expect(picker("route")).not.toBeNull());
    const options = [
      ...picker("route")!.querySelectorAll<HTMLButtonElement>("[data-conversation-route-option]"),
    ];
    expect(
      options.map((option) => [
        option.getAttribute("data-conversation-route-option"),
        option.disabled,
        option.getAttribute("aria-pressed"),
      ]),
    ).toEqual([
      ["agent", true, "true"],
      ["classifier-then-agent", true, "false"],
      ["classifier-only", true, "false"],
    ]);
    expect(
      picker("route")!.querySelector("[data-conversation-route-reason='fixed']")?.textContent,
    ).toBe("The application sets this chat's route.");
    document.dispatchEvent(new Event(SETTINGS_CHANGED_EVENT));
    await reconnect(feed);
    trigger(host, "route").click();
    await settled(() =>
      expect(
        picker("route")?.querySelector("[data-conversation-route-reason='fixed']"),
      ).not.toBeNull(),
    );
    expect(trigger(host, "route").getAttribute("aria-label")).toBe("Agent, set by the application");
    expect(commands()).toEqual([]);
  });

  test("opened before its state arrived the picker reads nothing; a fixed route that arrives shows locked without an error", async () => {
    server.replyCreate(() => ({ status: 200, body: { ok: true, conversationId: "chat-1" } }));
    const conversation = await conversations.open({ name: "support" });
    cleanup.push(() => conversation.close());
    await settled(() => expect(server.subscribed()).toContain("chat-1"));
    const host = pickers(conversation);
    trigger(host, "route").click();
    await settled(() => expect(picker("route")).not.toBeNull());
    document.dispatchEvent(new Event(SETTINGS_CHANGED_EVENT));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(commands()).toEqual([]);
    const feed = withSession(new FakeFeed("chat-1"));
    feed.action({ type: "route-updated", requested: "agent", effective: null, fixed: true });
    server.stream().push(feed.snapshot());
    await settled(() =>
      expect(trigger(host, "route").getAttribute("aria-label")).toBe(
        "Agent, set by the application",
      ),
    );
    // The popover stayed open.
    await settled(() =>
      expect(
        picker("route")?.querySelector("[data-conversation-route-reason='fixed']"),
      ).not.toBeNull(),
    );
    expect(picker("route")!.querySelector("[data-conversation-error='route']")).toBeNull();
    expect(commands()).toEqual([]);
  });

  test("a route that turns fixed drops the failed read's error", async () => {
    const feed = withSession(new FakeFeed("chat-1"));
    const conversation = await opened(feed);
    server.reply((request) => ({
      status: 409,
      body: {
        id: request.id,
        ok: false,
        failure: {
          kind: "diagnostic",
          diagnostic: diagnostic("KST_TEST_F", "the route settings cannot be read"),
        },
      },
    }));
    const host = pickers(conversation);
    trigger(host, "route").click();
    await settled(() =>
      expect(
        picker("route")?.querySelector("[data-conversation-error='route']")?.textContent,
      ).toContain("the route settings cannot be read"),
    );
    server
      .stream()
      .push(
        feed.action({ type: "route-updated", requested: "agent", effective: null, fixed: true }),
      );
    await settled(() =>
      expect(
        picker("route")?.querySelector("[data-conversation-route-reason='fixed']"),
      ).not.toBeNull(),
    );
    expect(picker("route")!.querySelector("[data-conversation-error='route']")).toBeNull();
  });

  test("a chat that follows its project route shows the state's route; opening reads it, and a choice is this chat's override", async () => {
    const feed = withSession(new FakeFeed("chat-1"));
    feed.action({ type: "route-updated", requested: "classifier-then-agent", effective: null });
    const conversation = await opened(feed);
    server.reply((request) => ({
      status: 200,
      body: {
        id: request.id,
        ok: true,
        command: request.command.type,
        data: {
          route: "classifier-then-agent",
          projectRoute: "classifier-then-agent",
          sessionRoute: null,
        },
      },
    }));
    const host = pickers(conversation);
    await settled(() =>
      expect(trigger(host, "route").getAttribute("data-conversation-route")).toBe(
        "classifier-then-agent",
      ),
    );
    expect(commands()).toEqual([]);
    trigger(host, "route").click();
    await settled(() =>
      expect(
        picker("route")
          ?.querySelector("[data-conversation-route-option='classifier-then-agent']")
          ?.getAttribute("aria-pressed"),
      ).toBe("true"),
    );
    expect(commands()).toEqual([{ type: "classifier_route" }]);
    picker("route")!
      .querySelector<HTMLButtonElement>("[data-conversation-route-option='agent']")!
      .click();
    await settled(() => expect(commands()).toHaveLength(2));
    expect(commands()[1]).toEqual({ type: "classifier_route", route: "agent" });
  });
});

describe("a chat without a conversation yet", () => {
  test("a program chat before its program: both pickers say why and send nothing", async () => {
    const conversation = implementation().programConversation({
      programId: () => null,
      onProgramChange: () => () => {},
      generate: async () => {
        throw new Error("no generate in this case");
      },
    });
    cleanup.push(() => conversation.close());
    const host = pickers(conversation);
    await settled(() => expect(trigger(host, "route")).not.toBeNull());
    for (const kind of ["route", "model"] as const) {
      trigger(host, kind).click();
      await settled(() =>
        expect(
          picker(kind)?.querySelector(`[data-conversation-${kind}-reason='no-conversation']`)
            ?.textContent,
        ).toBe("This chat has no conversation yet. Send a message to start it."),
      );
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      flush();
    }
    expect(commands()).toEqual([]);
  });
});
