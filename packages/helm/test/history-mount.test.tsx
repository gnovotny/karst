// @vitest-environment jsdom
// The page channel replays a cached history status the moment a listener subscribes. Dev builds
// refuse a reactive write in a component body, so History and its Undo/Redo steps subscribe after
// mount. Asserts no placement, per packages/helm/AGENTS.md.
import type { BrowserHistoryStatusV1 } from "@karst/authoring-surface/project-history-browser";
import { render } from "@solidjs/web";
import { afterEach, expect, test, vi } from "vitest";
import type { HistoryChannel } from "../src/panel/history-channel";
import { writeHistoryPanelMemory } from "../src/panel/history-memory";
import { mountHistoryPanel } from "../src/panel/history-panel";
import { HistorySteps } from "../src/panel/history-steps";

// The section tabs keep their trigger in view; jsdom has no layout to scroll.
Element.prototype.scrollIntoView ??= () => {};

const STATUS: BrowserHistoryStatusV1 = {
  incarnation: "inc-1",
  selection: { mode: "latest", generation: 0 },
  activation: null,
  latest: null,
  latestSequence: null,
  shortLength: 7,
  active: null,
  served: null,
  agentEditing: false,
  untouchedStarter: null,
  starterContent: false,
};

/**
 * A channel holding a cached status: it replays it at subscribe, as `subscribeHistory` does. With
 * `cached: false` it holds none and replays nothing.
 */
function cachedChannel(cached = true) {
  const send = vi.fn(async () => ({ kind: "unknown" as const, message: "offline" }));
  const replayed = vi.fn();
  const channel: HistoryChannel = {
    send,
    subscribe(listener) {
      if (cached) listener(STATUS);
      replayed();
      return () => {};
    },
    close() {},
  };
  return { channel, send, replayed };
}

/** A Helm shell open on the History tab: History reads only while its tab shows. */
const openHistory = (): HTMLElement => {
  writeHistoryPanelMemory({ section: "revisions", edits: {}, pending: null, invalidPending: null });
  const shell = document.body.appendChild(document.createElement("aside"));
  shell.setAttribute("data-helm-shell", "");
  shell.dataset.state = "open";
  shell.dataset.tab = "history";
  return shell.appendChild(document.createElement("div"));
};

afterEach(() => {
  document.body.replaceChildren();
  sessionStorage.clear();
});

test("opening History with a cached status reads once, as opening it without one does", async () => {
  const reads = async (cached: boolean): Promise<number> => {
    const { channel, send, replayed } = cachedChannel(cached);
    const mount = mountHistoryPanel(openHistory(), { channel });
    await vi.waitFor(() => expect(replayed).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    // Every read a refresh starts, and any second pass, has settled.
    for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setTimeout(resolve));
    mount.dispose();
    return send.mock.calls.length;
  };
  const without = await reads(false);
  expect(await reads(true)).toBe(without);
});

test("History mounts while the page channel holds a cached status", async () => {
  const { channel, send, replayed } = cachedChannel();
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const element = openHistory();
  try {
    const mount = mountHistoryPanel(element, { channel });
    await vi.waitFor(() => expect(replayed).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    expect(element.childElementCount).toBeGreaterThan(0);
    expect(errors).not.toHaveBeenCalled();
    mount.dispose();
  } finally {
    errors.mockRestore();
  }
});

test("Undo/Redo mounts while the page channel holds a cached status", async () => {
  const { channel, send, replayed } = cachedChannel();
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const element = document.body.appendChild(document.createElement("div"));
  try {
    const dispose = render(() => <HistorySteps channel={channel} />, element);
    await vi.waitFor(() => expect(replayed).toHaveBeenCalledOnce());
    // Following latest, the replay reads the revision page for the steps' targets.
    await vi.waitFor(() =>
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({ query: expect.objectContaining({ kind: "revisions" }) }),
      ),
    );
    expect(element.childElementCount).toBeGreaterThan(0);
    expect(errors).not.toHaveBeenCalled();
    dispose();
  } finally {
    errors.mockRestore();
  }
});
