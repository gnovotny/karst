// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createConversationSelection } from "../src/panel/selection";
import {
  HELM_STORAGE_KEYS,
  readBrowserStored,
  readStored,
  writeBrowserStored,
  writeStored,
} from "../src/panel/storage";

const TAB_STORAGE_READY = Symbol.for("karst.tab-storage.v2");
const originalOpener = Object.getOwnPropertyDescriptor(window, "opener");

beforeEach(() => {
  sessionStorage.clear();
  delete (globalThis as unknown as Record<symbol, unknown>)[TAB_STORAGE_READY];
});

afterEach(() => {
  vi.restoreAllMocks();
  if (originalOpener) Object.defineProperty(window, "opener", originalOpener);
  else delete (window as unknown as { opener?: unknown }).opener;
  delete (globalThis as unknown as Record<symbol, unknown>)[TAB_STORAGE_READY];
});

function documentWithOpener(openerId: string | null | undefined): void {
  delete (globalThis as unknown as Record<symbol, unknown>)[TAB_STORAGE_READY];
  Object.defineProperty(window, "opener", {
    configurable: true,
    value: openerId === undefined ? null : { sessionStorage: { getItem: () => openerId } },
  });
}

test("an opener-created tab starts with its own selection and open tools", () => {
  sessionStorage.setItem(HELM_STORAGE_KEYS.selectedSession, "opener-session");
  sessionStorage.setItem(HELM_STORAGE_KEYS.workspace, '{"text":"opener draft"}');
  sessionStorage.setItem(HELM_STORAGE_KEYS.tabId, "opener-tab");
  sessionStorage.setItem("unrelated", "keep");
  documentWithOpener("opener-tab");

  expect(readStored(HELM_STORAGE_KEYS.selectedSession)).toBeNull();
  expect(readStored(HELM_STORAGE_KEYS.workspace)).toBeNull();
  expect(sessionStorage.getItem("unrelated")).toBe("keep");
  expect(sessionStorage.getItem(HELM_STORAGE_KEYS.tabId)).not.toBe("opener-tab");

  writeStored(HELM_STORAGE_KEYS.workspace, '{"text":"new tab draft"}');
  expect(readStored(HELM_STORAGE_KEYS.workspace)).toBe('{"text":"new tab draft"}');
});

test("a storage refusal cannot expose an opener's cloned selection", () => {
  sessionStorage.setItem(HELM_STORAGE_KEYS.selectedSession, "opener-session");
  sessionStorage.setItem(HELM_STORAGE_KEYS.tabId, "opener-tab");
  documentWithOpener("opener-tab");
  const remove = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
    throw new Error("blocked");
  });

  expect(readStored(HELM_STORAGE_KEYS.selectedSession)).toBeNull();
  remove.mockRestore();
  expect(readStored(HELM_STORAGE_KEYS.selectedSession)).toBeNull();
});

test("a later full-document navigation with the same opener keeps this tab's state", () => {
  sessionStorage.setItem(HELM_STORAGE_KEYS.tabId, "opener-tab");
  sessionStorage.setItem(HELM_STORAGE_KEYS.selectedSession, "opener-session");
  documentWithOpener("opener-tab");
  expect(readStored(HELM_STORAGE_KEYS.selectedSession)).toBeNull();

  writeStored(HELM_STORAGE_KEYS.selectedSession, "this-tab-session");
  writeStored(HELM_STORAGE_KEYS.workspace, '{"text":"this tab draft"}');
  documentWithOpener("opener-tab");

  expect(readStored(HELM_STORAGE_KEYS.selectedSession)).toBe("this-tab-session");
  expect(readStored(HELM_STORAGE_KEYS.workspace)).toBe('{"text":"this tab draft"}');
});

test.each(["reload", "back_forward", "navigate"] as const)(
  "%s keeps the tab's selection and open tools",
  () => {
    sessionStorage.setItem(HELM_STORAGE_KEYS.tabId, "this-tab");
    sessionStorage.setItem(HELM_STORAGE_KEYS.selectedSession, "this-tab-session");
    sessionStorage.setItem(HELM_STORAGE_KEYS.workspace, '{"text":"this tab draft"}');
    documentWithOpener("opener-tab");

    expect(readStored(HELM_STORAGE_KEYS.selectedSession)).toBe("this-tab-session");
    expect(readStored(HELM_STORAGE_KEYS.workspace)).toBe('{"text":"this tab draft"}');
  },
);

test.each(["reload", "navigate"] as const)(
  "a legacy tab %s keeps its per-tab values before a tab id has been written",
  () => {
    sessionStorage.setItem(HELM_STORAGE_KEYS.selectedSession, "this-tab-session");
    sessionStorage.setItem(HELM_STORAGE_KEYS.workspace, '{"text":"unsent"}');
    documentWithOpener(null);

    expect(readStored(HELM_STORAGE_KEYS.selectedSession)).toBe("this-tab-session");
    expect(readStored(HELM_STORAGE_KEYS.workspace)).toBe('{"text":"unsent"}');
    expect(sessionStorage.getItem(HELM_STORAGE_KEYS.tabId)).not.toBeNull();
  },
);

test("ordinary navigation without an opener keeps the conversation and open tools", () => {
  sessionStorage.setItem("karst.helm.selected-session.v1", "this-tab-session");
  sessionStorage.setItem("karst.helm.workspace.v1", '{"text":"keep my draft"}');
  documentWithOpener(undefined);

  expect(createConversationSelection().current()).toBe("this-tab-session");
  expect(readStored(HELM_STORAGE_KEYS.workspace)).toBe('{"text":"keep my draft"}');
});

test("a per-browser value survives without tab storage, and a refusing store reads as nothing", () => {
  const key = HELM_STORAGE_KEYS.mode;
  localStorage.removeItem(key);
  expect(readBrowserStored(key)).toBeNull();
  writeBrowserStored(key, "dark");
  sessionStorage.clear();
  expect(readBrowserStored(key)).toBe("dark");
  localStorage.removeItem(key);

  const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  expect(readBrowserStored(key)).toBeNull();
  expect(() => writeBrowserStored(key, "dark")).not.toThrow();
  read.mockRestore();
  write.mockRestore();
});

test("the last selected conversation is kept for every tab; New chat keeps it", () => {
  localStorage.removeItem(HELM_STORAGE_KEYS.lastChat);
  const selection = createConversationSelection(null);
  selection.select("0eb0d605-bdff-44fe-a047-1879eb191953");
  selection.select(null);
  sessionStorage.clear();
  expect(readBrowserStored(HELM_STORAGE_KEYS.lastChat)).toBe(
    "0eb0d605-bdff-44fe-a047-1879eb191953",
  );
  // A new tab still starts with its own (none): the panel's first look opens the last chat.
  expect(createConversationSelection().current()).toBeNull();
  localStorage.removeItem(HELM_STORAGE_KEYS.lastChat);
});

test("the conversation selection is remembered per tab and restored after a reload", () => {
  const selection = createConversationSelection();
  expect(selection.current()).toBeNull();
  const changes: (string | null)[] = [];
  selection.subscribe((id) => changes.push(id));
  selection.select("conversation-a");
  selection.select("conversation-a");
  expect(changes).toEqual(["conversation-a"]);
  expect(readStored(HELM_STORAGE_KEYS.selectedSession)).toBe("conversation-a");
  // A reload builds the selection from this tab's storage.
  expect(createConversationSelection().current()).toBe("conversation-a");
  selection.select(null);
  expect(readStored(HELM_STORAGE_KEYS.selectedSession)).toBeNull();
  // A stored value that is no conversation id selects nothing.
  sessionStorage.setItem(HELM_STORAGE_KEYS.selectedSession, "..");
  expect(createConversationSelection().current()).toBeNull();
});
