// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { HELM_CLIENT_ATTRIBUTE } from "../src/binding";
import { LAUNCH_STORAGE_KEY, launchStore } from "../src/launch-store";
import type { SettingsChannel } from "../src/settings-channel";
import { SETTINGS_CHANGED_EVENT } from "../src/settings-events";
import type { SettingsLaunchV1 } from "../src/settings-protocol";

const launch = (model: string): SettingsLaunchV1 => ({
  revision: 1,
  launchSelection: { model, reasoning: "low" },
  route: "agent",
  classifier: null,
  instructionSets: { projectDefault: [], options: [], groups: [] },
});

/** A channel whose launch reads wait until `answer` releases them, one at a time. */
function channel(): {
  settings: SettingsChannel;
  reads: () => number;
  answer: (model: string) => void;
} {
  const waiting: ((value: SettingsLaunchV1) => void)[] = [];
  const unexpected = async (): Promise<never> => {
    throw new Error("not read in this file");
  };
  return {
    settings: {
      conversation: () => null,
      read: unexpected,
      readLaunch: () => new Promise((resolve) => waiting.push(resolve)),
      command: unexpected,
      nextLogin: unexpected,
      answer: unexpected,
    },
    reads: () => waiting.length,
    answer: (model) => waiting.shift()!(launch(model)),
  };
}

afterEach(() => {
  sessionStorage.clear();
  document.documentElement.removeAttribute(HELM_CLIENT_ATTRIBUTE);
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("launch store", () => {
  it("joins reads made while one is in flight: the pickers of both composers make one request", async () => {
    const { settings, reads, answer } = channel();
    const store = launchStore(settings);
    expect(launchStore(settings)).toBe(store);
    const replies = [store.read(), store.read(), store.read()];
    expect(reads()).toBe(1);
    answer("openai/gpt-6");
    for (const reply of replies) expect((await reply).launchSelection.model).toBe("openai/gpt-6");
    expect(store.last()?.launchSelection.model).toBe("openai/gpt-6");
    // A read after the answer asks again.
    void store.read();
    expect(reads()).toBe(1);
  });

  it("does not join a read that started before a settings change", async () => {
    const { settings, reads, answer } = channel();
    const store = launchStore(settings);
    const before = store.read();
    document.dispatchEvent(new Event(SETTINGS_CHANGED_EVENT));
    const after = store.read();
    expect(reads()).toBe(2);
    expect(store.read()).toBe(after);
    answer("old/model");
    answer("new/model");
    expect((await before).launchSelection.model).toBe("old/model");
    expect((await after).launchSelection.model).toBe("new/model");
  });

  it("keeps the page store's last answer for this tab, so the next page starts from it", async () => {
    document.documentElement.setAttribute(HELM_CLIENT_ATTRIBUTE, "pbc1_client");
    const fetch = vi.fn(async () => Response.json(launch("anthropic/claude")));
    vi.stubGlobal("fetch", fetch);
    const page = launchStore();
    expect(page.last()).toBeNull();
    await page.read();
    expect(fetch).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem(LAUNCH_STORAGE_KEY)).not.toBeNull();
    // A reload: a fresh module instance, no read yet.
    vi.resetModules();
    const reloaded = (await import("../src/launch-store")).launchStore();
    expect(reloaded).not.toBe(page);
    expect(reloaded.last()?.launchSelection.model).toBe("anthropic/claude");
    expect(fetch).toHaveBeenCalledOnce();
  });
});
