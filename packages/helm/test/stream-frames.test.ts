// @vitest-environment jsdom
// Streamed deltas reach Helm's view at most once per animation frame (BUGS #6621): the replay
// delivers about 400 deltas a second, a screen shows about 60. Every record still reaches the
// channel's reducer and listeners in order; only the binding's publish waits for the frame. Any
// other record, a command's answer, a link change and a switch publish at once, with the deltas
// pending before them.
import { createEffect, createRoot, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createConversationsChannel } from "@karst/chat/binding";
import type { PiEvent } from "@karst/chat/protocol";
import type { HelmState } from "@karst/chat/state";
import {
  assistantStart,
  FakeFeed,
  fakeHelmServer,
  textDelta,
  userMessage,
} from "../../chat/test/helpers/fake-helm-server";
import { createConversationSelection } from "../src/panel/selection";
import { STREAMED_PUBLISH_FALLBACK_MS, useHelmBinding } from "../src/panel/use-helm";

const CLIENT = "pbc1_0123456789abcdef0123456789abcdef";
const tick = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Animation frames run only when the test says so; a paused tab never runs them. */
let frames: (FrameRequestCallback | null)[] = [];
beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames[id - 1] = null;
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});
const frame = (): void => {
  const due = frames;
  frames = [];
  for (const callback of due) callback?.(performance.now());
  flush();
};

async function mounted() {
  const server = fakeHelmServer();
  const channel = createConversationsChannel({ fetch: server.fetch, clientId: () => CLIENT });
  const selection = createConversationSelection("c1");
  /** Every state the binding published, in order. */
  const published: HelmState[] = [];
  const { binding, dispose } = createRoot((dispose) => {
    const binding = useHelmBinding(channel, selection);
    createEffect(binding.state, (state) => {
      published.push(state);
    });
    return { binding, dispose };
  });
  flush();
  await vi.waitFor(() => expect(server.streams).toHaveLength(1));
  // The channel's own view of c1: every state its reducer reached, one per record.
  const view = channel.subscribe("c1");
  const reached: HelmState[] = [];
  view.onChange(() => {
    const state = view.state();
    if (state !== null) reached.push(state);
  });
  const feed = new FakeFeed("c1");
  server.stream().push(feed.snapshot());
  await vi.waitFor(() => expect(binding.view().loading).toBe(false));
  flush();
  /**
   * One record per stream read, applied before this returns, well within the fallback timer: a
   * burst of sends stays inside one frame.
   */
  const send = async (event: PiEvent): Promise<void> => {
    const seq = feed.seq + 1;
    server.stream().push(feed.event(event));
    await vi.waitFor(() => expect(view.cursor()?.seq).toBe(seq), { interval: 1 });
  };
  return {
    server,
    binding,
    selection,
    published,
    reached,
    feed,
    send,
    dispose: () => {
      view.release();
      dispose();
      channel.close();
    },
  };
}

describe("streamed deltas publish once per animation frame", () => {
  test("a burst of deltas within one frame publishes once, with every delta applied", async () => {
    const page = await mounted();
    await page.send(assistantStart());
    const before = page.published.length;
    for (const delta of ["a", "b", "c", "d", "e"]) await page.send(textDelta(delta));
    // Each delta reached the channel's reducer and listeners.
    expect(page.reached.slice(-5).map((state) => state.messages.at(-1))).toHaveLength(5);
    expect(page.published).toHaveLength(before);
    frame();
    expect(page.published).toHaveLength(before + 1);
    expect(page.binding.state()).toEqual(page.feed.state);
    // A frame with nothing pending publishes nothing.
    frame();
    expect(page.published).toHaveLength(before + 1);
    page.dispose();
  });

  test("any other record publishes at once, with the deltas pending before it", async () => {
    const page = await mounted();
    await page.send(assistantStart());
    await page.send(textDelta("a"));
    await page.send(textDelta("b"));
    const before = page.published.length;
    await page.send(userMessage("next"));
    flush();
    expect(page.published).toHaveLength(before + 1);
    expect(page.binding.state()).toEqual(page.feed.state);
    // The frame the deltas asked for has nothing left to publish.
    frame();
    expect(page.published).toHaveLength(before + 1);
    page.dispose();
  });

  test("a command's answer publishes at once, with the pending deltas", async () => {
    const page = await mounted();
    await page.send(assistantStart());
    const before = page.published.length;
    await page.send(textDelta("a"));
    expect(page.published).toHaveLength(before);
    expect((await page.binding.command({ type: "stop" })).ok).toBe(true);
    flush();
    expect(page.published).toHaveLength(before + 1);
    expect(page.binding.state()).toEqual(page.feed.state);
    page.dispose();
  });

  test("with animation frames paused (a hidden tab) the deltas publish on the fallback timer", async () => {
    const page = await mounted();
    await page.send(assistantStart());
    const before = page.published.length;
    for (const delta of ["a", "b", "c"]) await page.send(textDelta(delta));
    await tick(STREAMED_PUBLISH_FALLBACK_MS + 50);
    flush();
    expect(page.published).toHaveLength(before + 1);
    expect(page.binding.state()).toEqual(page.feed.state);
    page.dispose();
  });

  test("a stream's end publishes the pending deltas at once", async () => {
    const page = await mounted();
    await page.send(assistantStart());
    const before = page.published.length;
    await page.send(textDelta("a"));
    await page.send(textDelta("b"));
    page.server.stream().end();
    await vi.waitFor(() => expect(page.binding.view().link).toBe("retrying"));
    flush();
    expect(page.published.length).toBeGreaterThan(before);
    expect(page.published.at(-1)).toEqual(page.feed.state);
    page.dispose();
  });

  test("a switch publishes the conversation now shown; the one left publishes no pending delta", async () => {
    const page = await mounted();
    await page.send(assistantStart());
    await page.send(textDelta("a"));
    const before = page.published.length;
    page.selection.select("c2");
    flush();
    expect(page.binding.view()).toMatchObject({ conversationId: "c2", loading: true });
    expect(page.published).toHaveLength(before + 1);
    frame();
    expect(page.published).toHaveLength(before + 1);
    expect(page.binding.view().conversationId).toBe("c2");
    page.dispose();
  });

  test("the published states are the reducer's, in order, and the last is the unbatched result", async () => {
    const page = await mounted();
    const events: PiEvent[] = [
      assistantStart(),
      textDelta("a"),
      textDelta("b"),
      userMessage("between", 3),
      assistantStart(),
      textDelta("c"),
      textDelta("d"),
      textDelta("e"),
    ];
    for (const [index, event] of events.entries()) {
      await page.send(event);
      if (index % 3 === 2) frame();
    }
    frame();
    let last = -1;
    for (const state of page.published.slice(1)) {
      const at = page.reached.indexOf(state);
      expect(at).toBeGreaterThan(last);
      last = at;
    }
    expect(page.published.at(-1)).toBe(page.reached.at(-1));
    expect(page.binding.state()).toEqual(page.feed.state);
    page.dispose();
  });
});
