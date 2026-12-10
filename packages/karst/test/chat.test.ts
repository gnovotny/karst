// @vitest-environment jsdom
// `karst/chat`'s conversation API and its `node` server variant. `conversations` validates
// synchronously and delegates at call time to the installed implementation; without one (a server render) open and list reject
// KST_CONVERSATION_API_OUTSIDE_BROWSER. The server variant's `<Chat>`, `<CompactChat>` and `<ChatRoot>` render the empty slot
// the browser module renders while hydrating. The browser entry is covered in `packages/chat/test/chat-entry.test.tsx`.
import { readFileSync } from "node:fs";

import { render } from "../../solid-kernel/web/web.js";
import { afterEach, describe, expect, test } from "vitest";
import { conversations } from "../../client-runtime/src/conversations.js";
import * as server from "../src/exports/chat/server.js";
const CONVERSATIONS = Symbol.for("karst.conversations.v1");
const slot = globalThis as Record<PropertyKey, unknown>;
afterEach(() => {
  delete slot[CONVERSATIONS];
  document.body.replaceChildren();
});

describe("karst/chat conversations", () => {
  test.each([
    { name: "a", id: "b" },
    { name: "" },
    { name: "é".repeat(65) },
    { id: " " },
    { route: "classifier" },
    { instructions: "x".repeat(8 * 1024 + 1) },
    { policy: "standard" },
    { policy: "" },
    { policy: null },
    { instruction: "typo" },
    null,
    "support",
  ])("open throws TypeError synchronously before any delegation: %j", (options) => {
    let delegated = false;
    slot[CONVERSATIONS] = {
      revision: 3,
      conversations: {
        open: () => {
          delegated = true;
          return Promise.resolve();
        },
        list: () => Promise.resolve([]),
      },
    };
    expect(() => conversations.open(options as never)).toThrow(TypeError);
    expect(delegated).toBe(false);
  });
  test("accepts names of exactly 128 UTF-8 bytes and 8 KiB instructions, and delegates at call time", async () => {
    const seen: unknown[] = [];
    const implementation = {
      revision: 3,
      conversations: {
        open: (options: unknown) => {
          seen.push(options);
          return Promise.resolve("opened");
        },
        list: () => Promise.resolve(["row"]),
      },
    };
    // Revision 2 (before classifier questions as forms) is not the installed implementation.
    slot[CONVERSATIONS] = { ...implementation, revision: 2 };
    await expect(conversations.list()).rejects.toMatchObject({
      code: "KST_CONVERSATION_API_OUTSIDE_BROWSER",
    });
    slot[CONVERSATIONS] = implementation;
    const options = {
      name: "é".repeat(64),
      route: "classifier-only",
      instructions: "x".repeat(8 * 1024),
      policy: "reduced",
    };
    await expect(conversations.open(options as never)).resolves.toBe("opened");
    await expect(conversations.list()).resolves.toEqual(["row"]);
    expect(seen).toEqual([options]);
  });
});

describe("karst/chat chatInternals", () => {
  // `karst/helm` resolves each `@karst/chat/<subpath>` import to `chatInternals[subpath]` at load,
  // so an export the table lacks fails the panel only once a page loads it.
  test("carries every @karst/chat package export", () => {
    const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
    const manifest = JSON.parse(read("../../chat/package.json")) as {
      readonly exports: Readonly<Record<string, string>>;
    };
    const exported = Object.keys(manifest.exports).map((subpath) => subpath.replace(/^\.\//u, ""));
    // Read as text: the table imports chat's views, which this package's tests do not compile.
    const table = read("../src/exports/chat/internals.ts").split("Object.freeze({")[1]!;
    const carried = [...table.matchAll(/^ {2}(?:"([^"]+)"|(\w+)):/gmu)].map(
      (match) => match[1] ?? match[2]!,
    );
    expect(carried.sort()).toEqual(exported.sort());
  });
});

describe("karst/chat server variant (C39)", () => {
  test("exports the public names; open and list reject KST_CONVERSATION_API_OUTSIDE_BROWSER and the chats render an empty slot", async () => {
    expect(Object.keys(server).sort()).toEqual([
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
      "conversations",
    ]);
    const refusal = {
      ok: false,
      code: "KST_CONVERSATION_API_OUTSIDE_BROWSER",
      reason: "open-conversation-on-client",
      diagnostic: {
        code: "KST_CONVERSATION_API_OUTSIDE_BROWSER",
        fault: "user",
        repair: { id: "open-conversation-on-client", params: {} },
      },
    };
    await expect(server.conversations.open({ name: "support" })).rejects.toMatchObject(refusal);
    await expect(server.conversations.open()).rejects.toMatchObject(refusal);
    await expect(server.conversations.list()).rejects.toMatchObject(refusal);
    const conversation = { id: "chat-1" } as never;
    const dispose = render(
      () => [
        server.Chat({ conversation }),
        server.CompactChat({ conversation }),
        server.ChatRoot({ conversation, children: "never" }),
        Object.assign(document.createElement("p"), { textContent: "after" }),
      ],
      document.body,
    );
    expect(document.body.innerHTML).toBe("<p>after</p>");
    dispose();
  });
  test("a part outside a ChatRoot is the browser's TypeError", () => {
    expect(() => server.ChatTranscript({})).toThrow(/ChatTranscript needs a ChatRoot/u);
    expect(() => server.ChatComposer({})).toThrow(/ChatComposer needs a ChatRoot/u);
    expect(() => server.ChatQueue({})).toThrow(/ChatQueue needs a ChatRoot/u);
    expect(() => server.ChatStop()).toThrow(/ChatStop needs a ChatRoot/u);
    expect(() => server.ChatRoutePicker()).toThrow(/ChatRoutePicker needs a ChatRoot/u);
    expect(() => server.ChatModelPicker()).toThrow(/ChatModelPicker needs a ChatRoot/u);
    expect(() => server.ChatPicks()).toThrow(/ChatPicks needs a ChatRoot/u);
    expect(() => server.ChatPageContext()).toThrow(/ChatPageContext needs a ChatRoot/u);
  });
});
