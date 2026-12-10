// @vitest-environment jsdom
// The integrated Settings panel reads no status while its tab is hidden: the secrets status parses
// served modules, and a karstbox editor mounts the panel at page load. Asserts no placement, per
// packages/helm/AGENTS.md.
import { expect, test, vi } from "vitest";
import type { ConfigurationChannel } from "../src/panel/configuration-channel";
import type { DependencyChannel } from "../src/panel/dependency-channel";
import { HELM_SHELL_CHANGED_EVENT } from "../src/panel/helm-shell";
import type { ProjectChannel } from "../src/panel/project-channel";
import type { SecretsChannel } from "../src/panel/secrets-channel";
import type {
  KarstboxBridge,
  KarstboxBridgeHostElement,
} from "@karst/client-runtime/karstbox-bridge";
import { mountSettingsPanel } from "../src/panel/settings-panel";

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

test("integrated Settings reads its sections' status on the tab's first show, not at mount", async () => {
  const shell = document.body.appendChild(document.createElement("div"));
  shell.setAttribute("data-helm-shell", "");
  shell.dataset.state = "open";
  shell.dataset.tab = "chat";
  const setShell = (state: "open" | "closed", tab: string): void => {
    shell.dataset.state = state;
    shell.dataset.tab = tab;
    document.dispatchEvent(new CustomEvent(HELM_SHELL_CHANGED_EVENT));
  };
  const unavailable = async () => ({ kind: "unavailable" as const });
  const secrets = vi.fn(unavailable);
  const configuration = vi.fn(unavailable);
  const dependencies = vi.fn(unavailable);
  const exportAvailability = vi.fn(async () => ({
    default: "postgres" as const,
    modes: { sqlite: { available: true as const }, postgres: { available: true as const } },
  }));
  const mount = mountSettingsPanel(shell.appendChild(document.createElement("div")), {
    karstbox: false,
    secrets: { status: secrets } as unknown as SecretsChannel,
    configuration: { status: configuration } as unknown as ConfigurationChannel,
    dependencies: {
      status: dependencies,
      subscribe: () => () => {},
    } as unknown as DependencyChannel,
    project: {
      host: "local",
      exportAvailability,
      onReport: () => () => {},
    } as unknown as ProjectChannel,
  });

  await settle();
  setShell("closed", "settings");
  await settle();
  expect(secrets).not.toHaveBeenCalled();
  expect(configuration).not.toHaveBeenCalled();
  expect(dependencies).not.toHaveBeenCalled();

  setShell("open", "settings");
  await vi.waitFor(() => {
    expect(secrets).toHaveBeenCalledOnce();
    expect(configuration).toHaveBeenCalledOnce();
    expect(dependencies).toHaveBeenCalledOnce();
  });
  const probes = exportAvailability.mock.calls.length;

  // The sections stay mounted; showing the tab again re-reads export availability, and the
  // dependency status only while its route answered 404 (it may be bound after a restart).
  setShell("open", "chat");
  setShell("open", "settings");
  await settle();
  expect(secrets).toHaveBeenCalledOnce();
  expect(configuration).toHaveBeenCalledOnce();
  expect(dependencies).toHaveBeenCalledTimes(2);
  expect(exportAvailability).toHaveBeenCalledTimes(probes + 1);
  mount.dispose();
  shell.remove();
});

test("a karstbox editor's Settings uses the bridge the shell hands it and leaves its disposal to the shell", async () => {
  const shell = document.body.appendChild(document.createElement("div"));
  shell.setAttribute("data-helm-shell", "");
  shell.dataset.state = "closed";
  shell.dataset.tab = "chat";
  const root = document.documentElement;
  root.setAttribute("data-karstbox", "https://page.example.test");
  root.setAttribute("data-project-delivery-version", "b3:delivered");
  const bridge = {
    pageOrigin: "https://page.example.test",
    post: vi.fn(),
    exportProject: vi.fn(),
    setTelemetry: vi.fn(),
    switchStarter: vi.fn(),
    replay: vi.fn(),
    delivered: vi.fn(),
    state: () => ({ persisted: null, telemetry: null, starters: null, replays: null }),
    subscribe: () => () => {},
    onReport: () => () => {},
    watchResources: () => () => {},
    dispose: vi.fn(),
  } satisfies KarstboxBridge;
  const host: KarstboxBridgeHostElement = shell.appendChild(document.createElement("div"));
  host.karstboxBridge = bridge;
  const selector = { acceptedRevisionId: "r2", acceptedRecordId: "c2" };
  const mount = mountSettingsPanel(host, {
    // An accepted change landed before this mount: the first status serves another release.
    history: {
      subscribe: (listener) => {
        listener({ latest: selector, served: { selector, versionId: "b3:newer" } });
        return () => {};
      },
    },
  });
  await settle();
  expect(bridge.post.mock.calls).toContainEqual(["accepted"]);
  // The shell reports the first delivery.
  expect(bridge.delivered).not.toHaveBeenCalled();
  mount.dispose();
  expect(bridge.dispose).not.toHaveBeenCalled();
  root.removeAttribute("data-karstbox");
  root.removeAttribute("data-project-delivery-version");
  shell.remove();
});

test("an unframed karstbox editor has no handed bridge and mounts with its controls disabled", async () => {
  const shell = document.body.appendChild(document.createElement("div"));
  shell.setAttribute("data-helm-shell", "");
  shell.dataset.tab = "chat";
  document.documentElement.setAttribute("data-karstbox", "https://page.example.test");
  const history = { subscribe: vi.fn(() => () => {}) };
  const mount = mountSettingsPanel(shell.appendChild(document.createElement("div")), { history });
  await settle();
  expect(history.subscribe).not.toHaveBeenCalled();
  mount.dispose();
  document.documentElement.removeAttribute("data-karstbox");
  shell.remove();
});
