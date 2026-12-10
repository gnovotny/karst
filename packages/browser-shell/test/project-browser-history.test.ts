// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { PROJECT_BROWSER_PATHS_V1 } from "../src/project-browser-protocol";
import { ownProjectBrowserBootstrapV1 } from "../src/project-bootstrap-protocol";
import { ProjectShellAssets } from "../src/project-shell-assets";
import { createProjectHelmChrome } from "../src/project-browser-chrome";
import { createStandaloneHelm } from "../src/project-browser-helm";
import {
  createPreservedProjectReload,
  PROJECT_RELOAD_SETTLE_MS,
  createProjectHistory,
  preserveProjectComposer,
  type HistoryPanelMount,
} from "../src/project-browser-history";
import { CHAT_COMPOSER_STORAGE_KEY, chatComposerStore } from "@karst/chat/composer-store";

const PAGE_STORE = Symbol.for("karst.chat.composer-store.v1");
const holder = document.defaultView! as Window & { [PAGE_STORE]?: unknown };
let history: HistoryPanelMount | undefined;
afterEach(() => {
  history?.dispose();
  history = undefined;
  delete holder[PAGE_STORE];
  vi.restoreAllMocks();
  sessionStorage.clear();
  document.body.replaceChildren();
});

function documentHosts() {
  document.body.innerHTML =
    "<div data-helm><aside>Old embedded chat</aside></div>" +
    '<aside data-helm-shell data-tab="history"><div data-history data-history-module="/current-panel.js" role="tabpanel"></div></aside>' +
    "<div data-project-application inert>Old application</div>";
  return document.querySelector<HTMLElement>("[data-history]")!;
}

it("mounts current history independently of old chat and forwards only this document's installation", async () => {
  const host = documentHosts();
  const setInstalled = vi.fn();
  const dispose = vi.fn();
  let loaded!: (value: unknown) => void;
  history = createProjectHistory(
    document,
    () =>
      new Promise((resolve) => {
        loaded = resolve;
      }),
  );
  history.setInstalled({ phase: "active", versionId: "old-version" });
  loaded({
    mountHistoryPanel(element: HTMLElement) {
      element.textContent = "History controls";
      return { setInstalled, dispose, prepareReload: () => true };
    },
  });
  await vi.waitFor(() => expect(host.textContent).toBe("History controls"));
  expect(setInstalled).toHaveBeenLastCalledWith({ phase: "active", versionId: "old-version" });
  document.querySelector("[data-project-application]")!.remove();
  history.setInstalled({ phase: "failed", versionId: null });
  expect(host.textContent).toBe("History controls");
  expect(setInstalled).toHaveBeenLastCalledWith({ phase: "failed", versionId: null });
  history.dispose();
  expect(dispose).toHaveBeenCalledOnce();
});

it("loads nothing until the Helm chrome first shows the history tab", async () => {
  const host = documentHosts();
  const shell = host.closest<HTMLElement>("[data-helm-shell]")!;
  shell.dataset.tab = "chat";
  host.hidden = true;
  const mountHistoryPanel = vi.fn(() => ({
    dispose() {},
    prepareReload: () => true,
    setInstalled() {},
  }));
  const load = vi.fn(async () => ({ mountHistoryPanel }));
  history = createProjectHistory(document, load);
  // The chrome sets the selected tab and every panel's visibility in one effect.
  shell.dataset.tab = "settings";
  await Promise.resolve();
  expect(load).not.toHaveBeenCalled();
  expect(history.prepareReload()).toBe(true);
  shell.dataset.tab = "history";
  host.hidden = false;
  await vi.waitFor(() => expect(mountHistoryPanel).toHaveBeenCalledOnce());
  host.hidden = true;
  host.hidden = false;
  await Promise.resolve();
  expect(load).toHaveBeenCalledOnce();
});

it("makes module failure retryable and never mounts after disposal", async () => {
  const host = documentHosts();
  const mountHistoryPanel = vi.fn(() => ({
    dispose() {},
    prepareReload: () => true,
    setInstalled() {},
  }));
  const load = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({ mountHistoryPanel });
  history = createProjectHistory(document, load);
  await vi.waitFor(() => expect(host.textContent).toContain("offline"));
  host.querySelector("button")!.click();
  history.dispose();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  expect(mountHistoryPanel).not.toHaveBeenCalled();
});

const PANEL_ENTRY = `/m/b3-${"1".repeat(32)}.js`;

it("emits an independent current history host beside SSR markup and retries after an old embedded chat wins arbitration", async () => {
  const encoder = new TextEncoder();
  const assets = new ProjectShellAssets(
    {
      javascript: encoder.encode("export{}"),
      stylesheet: encoder.encode("main{display:block}"),
      uiStylesheet: encoder.encode("[data-helm]{display:block}"),
      graphJavascript: encoder.encode("export class Graph {}"),
      highlighterJavascript: encoder.encode(
        "export async function highlightCode(){return '<pre>test</pre>'}",
      ),
      sansFontLatin: new Uint8Array([1]),
      sansFontLatinExt: new Uint8Array([2]),
      programRuntimeJavascript: encoder.encode(
        "export async function mountProgramClient(){return{ok:false,diagnostics:[]}}",
      ),
    },
    { entry: PANEL_ENTRY, base: `/m/b3-${"2".repeat(32)}.js`, preloads: [], modules: new Map() },
  );
  const bootstrap = ownProjectBrowserBootstrapV1({
    revision: 2,
    browserOrigin: "http://127.0.0.1:3000",
    browserClientId: `pbc1_${"a".repeat(32)}`,
    paths: PROJECT_BROWSER_PATHS_V1,
    bounds: {
      sseMaxEventBytes: 32_768,
      sseMaxFieldBytes: 32_768,
      immutableCacheEntries: 2,
      immutableCacheBytes: 1_024,
      immutableAssetBytes: 512,
    },
  });
  const emitted = new TextDecoder().decode(
    assets.document({
      bootstrap,
      inert: true,
      mountHtml: "<div data-app-host data-app-mount data-ssr-root><p>SSR application</p></div>",
    }),
  );
  const parsed = new DOMParser().parseFromString(emitted, "text/html");
  document.head.innerHTML = parsed.head.innerHTML;
  document.body.innerHTML = parsed.body.innerHTML;

  const helmHost = document.querySelector<HTMLElement>("[data-helm]")!;
  const embeddedChat = document.createElement("aside");
  embeddedChat.textContent = "Old embedded chat";
  helmHost.append(embeddedChat);
  const mountHelmChrome = vi.fn(() => () => {});
  const mountHelmPanel = vi.fn(() => () => {});
  const loadHelm = vi.fn(async () => ({ mountHelmPanel, mountHelmChrome }));
  createProjectHelmChrome(document, loadHelm);
  const helm = createStandaloneHelm(document, loadHelm);
  helm.setApplicationMounted(true);

  const host = document.querySelector<HTMLElement>("[data-history]")!;
  host.setAttribute("role", "tabpanel");
  host.hidden = false;
  document.querySelector<HTMLElement>("[data-helm-shell]")!.dataset.tab = "history";
  const observation = { phase: "active", versionId: "ssr-version" };
  const setInstalled = vi.fn();
  const dispose = vi.fn();
  const mountHistoryPanel = vi.fn((element: HTMLElement) => {
    const launcher = document.createElement("button");
    launcher.textContent = "History";
    element.append(launcher);
    return { setInstalled, dispose, prepareReload: () => true };
  });
  const loadHistory = vi
    .fn()
    .mockRejectedValueOnce(new Error("panel offline"))
    .mockResolvedValueOnce({ mountHistoryPanel });
  history = createProjectHistory(document, loadHistory);
  history.setInstalled(observation);

  expect(document.querySelector("div[data-project-application]")?.hasAttribute("inert")).toBe(true);
  expect(document.querySelector("[data-ssr-root]")?.textContent).toContain("SSR application");
  // Every Helm host sits in the Helm aside, before and outside the inert application mount.
  const helmShell = document.querySelector("[data-helm-shell]");
  for (const selector of [
    "[data-projection]",
    "[data-history]",
    "[data-providers]",
    "[data-settings]",
    "[data-programs]",
    "[data-helm-side]",
  ]) {
    expect(helmShell?.contains(document.querySelector(selector)), selector).toBe(true);
  }
  // The dock's host follows the aside as a body child, also before the inert mount.
  const dockHost = helmShell?.nextElementSibling;
  expect(dockHost?.matches("[data-helm-dock]")).toBe(true);
  expect(dockHost?.nextElementSibling).toBe(document.querySelector("[data-project-application]"));
  await vi.waitFor(() => expect(host.textContent).toContain("panel offline"));
  expect(mountHelmChrome).toHaveBeenCalledOnce();
  expect(mountHelmPanel).not.toHaveBeenCalled();
  expect(embeddedChat.isConnected).toBe(true);

  host.querySelector<HTMLButtonElement>("button")!.click();
  await vi.waitFor(() => expect(host.textContent).toBe("History"));
  expect(loadHistory).toHaveBeenCalledTimes(2);
  expect(loadHistory).toHaveBeenNthCalledWith(1, PANEL_ENTRY);
  expect(mountHistoryPanel).toHaveBeenCalledWith(host);
  expect(setInstalled).toHaveBeenCalledWith(observation);
  expect(embeddedChat.isConnected).toBe(true);
  history.dispose();
  expect(dispose).toHaveBeenCalledOnce();
});

it("writes the page's chat drafts again before a reload; a page without a store has nothing to keep", () => {
  expect(preserveProjectComposer(holder)).toBe(true);
  const store = chatComposerStore();
  store.update("A", (draft) => ({ ...draft, text: "unsent Alpha", extra: { attachments: [] } }));
  store.update("B", (draft) => ({ ...draft, pending: [{ id: "send-b", text: "pending Beta" }] }));
  // Storage cleared behind the page store's back: the reload preparation writes it again.
  sessionStorage.removeItem(CHAT_COMPOSER_STORAGE_KEY);
  expect(preserveProjectComposer(holder)).toBe(true);
  expect(JSON.parse(sessionStorage.getItem(CHAT_COMPOSER_STORAGE_KEY)!)).toEqual({
    conversations: [
      ["A", { text: "unsent Alpha", pending: [], failed: [], extra: { attachments: [] } }],
      ["B", { text: "", pending: [{ id: "send-b", text: "pending Beta" }], failed: [] }],
    ],
  });
});

it("blocks every reload on unpreserved input and retries without claiming a switch", () => {
  documentHosts();
  chatComposerStore().update("A", (draft) => ({ ...draft, text: "newer than storage" }));
  sessionStorage.clear();
  const write = vi
    .spyOn(Object.getPrototypeOf(holder.sessionStorage), "setItem")
    .mockImplementation(() => {
      throw new Error("quota");
    });
  const reload = vi.fn();
  const prepareReload = vi.fn(() => true);
  const request = createPreservedProjectReload(document, { prepareReload }, reload);
  expect(request()).toBe(false);
  expect(prepareReload).toHaveBeenCalledOnce();
  expect(reload).not.toHaveBeenCalled();
  expect(document.querySelector("[data-history-reload-blocked]")!.textContent).toContain(
    "has not switched",
  );
  write.mockRestore();
  document.querySelector<HTMLButtonElement>("[data-history-reload-blocked] button")!.click();
  expect(reload).toHaveBeenCalledOnce();
  expect(request()).toBe(true);
  expect(reload).toHaveBeenCalledOnce();
  expect(JSON.parse(sessionStorage.getItem(CHAT_COMPOSER_STORAGE_KEY)!)).toEqual({
    conversations: [["A", { text: "newer than storage", pending: [], failed: [] }]],
  });
});

it("joins a reload in flight, but reloads afresh once a cancelled navigation outlived the settle window", () => {
  documentHosts();
  const reload = vi.fn();
  let now = 1_000;
  const request = createPreservedProjectReload(
    document,
    { prepareReload: () => true },
    reload,
    () => now,
  );
  expect(request()).toBe(true);
  expect(request()).toBe(true);
  expect(reload).toHaveBeenCalledOnce();
  now += PROJECT_RELOAD_SETTLE_MS;
  expect(request()).toBe(true);
  expect(reload).toHaveBeenCalledTimes(2);
});

it("retains the document when history cannot preserve an unknown operation", () => {
  documentHosts();
  const reload = vi.fn();
  const request = createPreservedProjectReload(document, { prepareReload: () => false }, reload);
  expect(request()).toBe(false);
  expect(request()).toBe(false);
  expect(reload).not.toHaveBeenCalled();
  expect(document.querySelectorAll("[data-history-reload-blocked]")).toHaveLength(1);
});
