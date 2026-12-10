// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { createProjectSettings } from "../src/project-browser-settings";
import type {
  ProjectionGraphHostElement,
  SettingsPanelMount,
} from "../src/project-browser-settings";

let mount: SettingsPanelMount | undefined;
afterEach(() => {
  mount?.dispose();
  mount = undefined;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

test("current settings mounts independently of an old chat and failed application", async () => {
  document.body.innerHTML =
    "<div data-helm><aside>Old embedded chat</aside></div>" +
    '<aside data-helm-shell data-tab="settings"><div data-settings data-settings-module="/current-panel.js" role="tabpanel"></div></aside>' +
    "<div data-project-application inert>Failed application</div>";
  const host = document.querySelector<HTMLElement>("[data-settings]")!;
  const dispose = vi.fn();
  const prepareReload = vi.fn(() => true);
  mount = createProjectSettings(document, async () => ({
    mountSettingsPanel(element: HTMLElement) {
      element.textContent = "Settings controls";
      return { dispose, prepareReload };
    },
  }));
  await vi.waitFor(() => expect(host.textContent).toBe("Settings controls"));
  expect(document.querySelector("[data-helm]")?.textContent).toContain("Old embedded chat");
  expect(mount.prepareReload()).toBe(true);
  document.querySelector("[data-project-application]")?.remove();
  expect(host.textContent).toBe("Settings controls");
  mount.dispose();
  expect(dispose).toHaveBeenCalledOnce();
});

test("a failed settings module is visible and retryable", async () => {
  document.body.innerHTML =
    '<aside data-helm-shell data-tab="settings"><div data-settings data-settings-module="/current-panel.js" role="tabpanel"></div></aside>';
  const host = document.querySelector<HTMLElement>("[data-settings]")!;
  const load = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({
      mountSettingsPanel(element: HTMLElement) {
        element.textContent = "Settings controls";
        return { dispose() {}, prepareReload: () => true };
      },
    });
  mount = createProjectSettings(document, load);
  await vi.waitFor(() => expect(host.textContent).toContain("offline"));
  host.querySelector("button")!.click();
  await vi.waitFor(() => expect(host.textContent).toBe("Settings controls"));
  expect(load).toHaveBeenCalledTimes(2);
});

test("Projection, Providers and Settings each load on the first show of their own tab", async () => {
  document.body.innerHTML =
    '<aside data-helm-shell data-tab="chat">' +
    '<div data-projection data-projection-module="/current-panel.js" role="tabpanel" hidden></div>' +
    '<div data-providers data-providers-module="/current-panel.js" role="tabpanel" hidden></div>' +
    '<div data-settings data-settings-module="/current-panel.js" role="tabpanel" hidden></div></aside>';
  const shell = document.querySelector<HTMLElement>("[data-helm-shell]")!;
  const projection = document.querySelector<HTMLElement>("[data-projection]")!;
  const providers = document.querySelector<HTMLElement>("[data-providers]")!;
  const settings = document.querySelector<HTMLElement>("[data-settings]")!;
  const kept = vi.fn(() => false);
  const load = vi.fn(async () => ({
    mountProjectionPanel(element: HTMLElement) {
      element.textContent = "Projection view";
      return { dispose() {}, prepareReload: () => true };
    },
    mountProvidersPanel(element: HTMLElement) {
      element.textContent = "Provider controls";
      return { dispose() {}, prepareReload: kept };
    },
    mountSettingsPanel(element: HTMLElement) {
      element.textContent = "Settings controls";
      return { dispose() {}, prepareReload: () => true };
    },
  }));
  mount = createProjectSettings(document, load);
  await Promise.resolve();
  expect(load).not.toHaveBeenCalled();
  shell.dataset.tab = "providers";
  providers.hidden = false;
  await vi.waitFor(() => expect(providers.textContent).toBe("Provider controls"));
  expect(settings.textContent).toBe("");
  expect(load).toHaveBeenCalledOnce();
  // A panel that could not keep its input fails the reload preparation.
  expect(mount.prepareReload()).toBe(false);
  expect(kept).toHaveBeenCalledOnce();
  shell.dataset.tab = "settings";
  providers.hidden = true;
  settings.hidden = false;
  await vi.waitFor(() => expect(settings.textContent).toBe("Settings controls"));
  expect(providers.textContent).toBe("Provider controls");
  expect(projection.textContent).toBe("");
  expect(load).toHaveBeenCalledTimes(2);
  shell.dataset.tab = "projection";
  settings.hidden = true;
  projection.hidden = false;
  await vi.waitFor(() => expect(projection.textContent).toBe("Projection view"));
  expect(load).toHaveBeenCalledTimes(3);
});

test("Logs loads on its tab's first show, and never while the tab is not selected", async () => {
  document.body.innerHTML =
    '<aside data-helm-shell data-tab="chat">' +
    '<div data-logs data-logs-module="/current-panel.js" role="tabpanel" hidden></div></aside>';
  const shell = document.querySelector<HTMLElement>("[data-helm-shell]")!;
  const logs = document.querySelector<HTMLElement>("[data-logs]")!;
  const load = vi.fn(async () => ({
    mountLogsPanel(element: HTMLElement) {
      element.textContent = "Logs view";
      return { dispose() {}, prepareReload: () => true };
    },
  }));
  mount = createProjectSettings(document, load);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(load).not.toHaveBeenCalled();
  shell.dataset.tab = "logs";
  logs.hidden = false;
  await vi.waitFor(() => expect(logs.textContent).toBe("Logs view"));
});

test("the Projection host carries the shell's loader for a content-addressed graph module only", () => {
  const graph = `/__karst/project/shell/javascript/b3:${"c".repeat(32)}`;
  document.body.innerHTML = `<aside data-helm-shell data-tab="chat"><div data-projection data-projection-graph-module="${graph}"></div></aside>`;
  mount = createProjectSettings(document, async () => ({}));
  const host = document.querySelector<ProjectionGraphHostElement>("[data-projection]")!;
  expect(typeof host.karstLoadProjectionGraph).toBe("function");
  mount.dispose();
  document.body.innerHTML =
    '<aside data-helm-shell data-tab="chat"><div data-projection data-projection-graph-module="/graph.js"></div></aside>';
  mount = createProjectSettings(document, async () => ({}));
  expect(
    document.querySelector<ProjectionGraphHostElement>("[data-projection]")!
      .karstLoadProjectionGraph,
  ).toBeUndefined();
});

test("a karstbox editor renders Settings without its tab's first show, after the first delivery", async () => {
  document.documentElement.setAttribute("data-karstbox", "https://page.example");
  try {
    document.body.innerHTML =
      '<aside data-helm-shell data-tab="providers">' +
      '<div data-providers data-providers-module="/current-panel.js" role="tabpanel"></div>' +
      '<div data-settings data-settings-module="/current-panel.js" role="tabpanel" hidden></div></aside>';
    const settings = document.querySelector<HTMLElement>("[data-settings]")!;
    mount = createProjectSettings(document, async () => ({
      mountProvidersPanel(element: HTMLElement) {
        element.textContent = "Provider controls";
        return { dispose() {}, prepareReload: () => true };
      },
      mountSettingsPanel(element: HTMLElement) {
        element.textContent = "Settings controls";
        return { dispose() {}, prepareReload: () => true };
      },
    }));
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
    expect(settings.textContent).toBe("");
    document.documentElement.setAttribute("data-project-delivery", "installed");
    await vi.waitFor(() => expect(settings.textContent).toBe("Settings controls"));
    expect(settings.hidden).toBe(true);
  } finally {
    document.documentElement.removeAttribute("data-karstbox");
    document.documentElement.removeAttribute("data-project-delivery");
  }
});
