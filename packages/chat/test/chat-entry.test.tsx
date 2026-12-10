// @vitest-environment jsdom
// The `karst/chat` browser entry (#1143): its runtime roster,
// the `chatInternals` namespace `karst/helm` reads chat through, and the implementation it
// installs when it loads, which works on a document without the generated Helm root: the page
// channel, the parts, and the generation status read a run follow settles on. An exported app
// (no project client identity) keeps KST_CONVERSATION_API_OUTSIDE_BROWSER.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import * as entry from "../../karst/src/exports/chat/index";
import { Chat, chatInternals, conversations } from "../../karst/src/exports/chat/index";
import type { ConversationsImplementationV1 } from "@karst/client-runtime/conversations";
import * as binding from "../src/binding";
import * as chat from "../src/chat";
import {
  FakeFeed,
  fakeHelmServer,
  userMessage,
  type FakeHelmServer,
} from "./helpers/fake-helm-server";

const IMPLEMENTATION = Symbol.for("karst.conversations.v1");
const slot = globalThis as Record<PropertyKey, unknown>;
// What the entry installed when it loaded; nothing else in this file installs one.
const installed = slot[IMPLEMENTATION] as ConversationsImplementationV1 | undefined;
const CLIENT = "pbc1_0123456789abcdef0123456789abcdef";
const RUN = "mgr1_run";

let server: FakeHelmServer;
let generation: { readonly runId: string; readonly status: string } | null;
let generationReads: unknown[];
const cleanup: (() => void)[] = [];

beforeEach(() => {
  server = fakeHelmServer();
  generation = null;
  generationReads = [];
  document.documentElement.setAttribute("data-project-client", CLIENT);
  vi.stubGlobal("fetch", async (input: string, init: RequestInit): Promise<Response> => {
    if (input !== "/__karst/program/generation") return server.fetch(input, init);
    generationReads.push({
      client: new Headers(init.headers).get(binding.HELM_CLIENT_HEADER),
      body: JSON.parse(init.body as string) as unknown,
    });
    const run =
      generation === null
        ? null
        : {
            ...generation,
            origin: "application",
            submissions: 1,
            expectedHead: null,
            startedAt: "2026-10-23T00:00:00.000Z",
            settledAt: null,
            settledRevisionId: null,
            diagnostics: [],
          };
    return new Response(
      JSON.stringify({
        revision: 1,
        kind: "generation",
        programId: "dash",
        head: null,
        persistence: "ephemeral",
        settledHead: null,
        savedHead: null,
        reservation: null,
        run,
        asking: false,
      }),
      { status: 200 },
    );
  });
});

afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
  binding.setHelmPageChannel(undefined);
  document.documentElement.removeAttribute("data-project-client");
  document.body.replaceChildren();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

async function settled(assertion: () => void): Promise<void> {
  await vi.waitFor(() => {
    flush();
    assertion();
  });
}

describe("karst/chat entry", () => {
  test("exports the public names and one internal namespace", () => {
    expect(Object.keys(entry).sort()).toEqual([
      "Chat",
      "ChatComposer",
      "ChatModelPicker",
      "ChatPageContext",
      "ChatPicks",
      "ChatQueue",
      "ChatRoot",
      "ChatRoutePicker",
      "ChatStop",
      "ChatTranscript",
      "CompactChat",
      "chatInternals",
      "conversations",
    ]);
    expect(entry.ChatRoot).toBe(chat.ChatRoot);
    expect(entry.CompactChat).toBe(chat.CompactChat);
  });

  test("chatInternals carries each @karst/chat package export as its module namespace", () => {
    const manifest = JSON.parse(
      readFileSync(join(import.meta.dirname, "../package.json"), "utf8"),
    ) as { exports: Record<string, string> };
    expect(Object.keys(chatInternals).sort()).toEqual(
      Object.keys(manifest.exports)
        .map((subpath) => subpath.slice(2))
        .sort(),
    );
    expect(chatInternals["binding"]).toBe(binding);
    expect(chatInternals["chat"]).toBe(chat);
    expect(Object.isFrozen(chatInternals)).toBe(true);
  });

  test("without a Helm root, the implementation it installed opens chats over the page channel and renders them", async () => {
    expect(installed).toMatchObject({ revision: 3 });
    expect(typeof installed?.programConversation).toBe("function");
    expect(slot[IMPLEMENTATION]).toBe(installed);
    const feed = new FakeFeed("chat-1");
    feed.event(userMessage("hello"));
    server.replyCreate(() => ({ status: 200, body: { ok: true, conversationId: "chat-1" } }));
    const conversation = await conversations.open({ name: "support" });
    cleanup.push(() => conversation.close());
    expect(server.createRequests).toMatchObject([{ kind: "app", name: "support" }]);
    await settled(() => expect(server.subscribed()).toContain("chat-1"));
    expect(server.stream().headers.get(binding.HELM_CLIENT_HEADER)).toBe(CLIENT);
    server.stream().push(feed.snapshot());
    const host = document.createElement("div");
    document.body.append(host);
    cleanup.push(render(() => <Chat conversation={conversation} />, host));
    await settled(() =>
      expect(host.querySelector('[data-chat] [data-helm-message="user"]')?.textContent).toContain(
        "hello",
      ),
    );
    expect(host.querySelector("[data-conversation-input]")).not.toBeNull();
  });

  test("a run follow settles on the default generation status read", async () => {
    generation = { runId: RUN, status: "running" };
    const release = installed!.followRun({ programId: "dash", runId: RUN });
    cleanup.push(release);
    await settled(() => expect(server.subscribed()).toContain("chat-of-dash"));
    expect(generationReads).toEqual([{ client: CLIENT, body: { revision: 1, programId: "dash" } }]);
    // A reconnect of the project events stream reads the status again; the run settled meanwhile.
    generation = { runId: RUN, status: "settled" };
    document.dispatchEvent(
      new CustomEvent("host:program-changed", { detail: { kind: "feed-open" } }),
    );
    await settled(() => expect(server.subscribed()).not.toContain("chat-of-dash"));
    expect(generationReads).toHaveLength(2);
  });

  test("an exported app has no project client identity: open and list refuse KST_CONVERSATION_API_OUTSIDE_BROWSER without a request", async () => {
    document.documentElement.removeAttribute("data-project-client");
    const refusal = {
      ok: false,
      code: "KST_CONVERSATION_API_OUTSIDE_BROWSER",
      reason: "open-conversation-on-client",
    };
    await expect(conversations.open({ name: "support" })).rejects.toMatchObject(refusal);
    await expect(conversations.list()).rejects.toMatchObject(refusal);
    expect(server.creates).toEqual([]);
    expect(server.lists).toEqual([]);
    expect(server.streams).toEqual([]);
  });
});
