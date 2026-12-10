import { afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  createHttpQueryRefreshTransport,
  type QueryRefreshEvent,
} from "../../client-runtime/src/query-transport.js";
import { releaseImageIdOfArtifact } from "../src/artifact-image.js";
import { admitSelectedArtifactForServing } from "../src/selected-artifact-admission.js";
import type { PinnedVersion } from "../src/serving-state.js";
import { openQueryWire, type QueryRefreshFrame } from "../src/query-wire.js";
import { HostResponseDouble } from "./fixtures/host-response-double.js";
import {
  mintQueryWireIdentity,
  queryWireArtifact,
  QUERY_WIRE_PINS,
  scriptedRefreshPort,
} from "./query-wire-support.js";

const INTERVAL = 30_000;
let pin: PinnedVersion;
beforeAll(async () => {
  const artifact = await queryWireArtifact("query-wire-keepalive");
  const releaseImageId = await releaseImageIdOfArtifact(artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: {
      releaseImageId,
      artifactPins: QUERY_WIRE_PINS,
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
    },
  });
  pin = { v: artifact.v, releaseImageId, artifact, selected, release() {} };
});
afterEach(() => vi.useRealTimers());

async function opened() {
  const response = new HostResponseDouble();
  const release = vi.fn();
  const unsubscribe = vi.fn();
  let publish!: (event: QueryRefreshFrame) => boolean;
  const identity = mintQueryWireIdentity({ releaseImageId: pin.releaseImageId });
  const { port, record } = scriptedRefreshPort({ identity });
  const result = await openQueryWire({
    attachment: {
      ...port,
      subscribeLive(_handle, next) {
        publish = next;
      },
      unsubscribeLive: unsubscribe,
    },
    pinned: { ...pin, release },
    session: { sessionId: identity.sessionId, incarnation: identity.sessionIncarnation },
    userId: null,
    callerRoles: null,
    activationId: identity.activationId,
    wireRequest: { bindings: [record.handle] },
    response,
  });
  if (!result.ok) throw new Error("fixture attachment refused");
  return { response, release, unsubscribe, publish, controller: result.controller };
}

it("keeps an idle admitted stream alive without semantic frames, and respects backpressure", async () => {
  vi.useFakeTimers();
  const live = await opened();
  try {
    await vi.advanceTimersByTimeAsync(INTERVAL * 11);
    expect(live.response.chunks.slice(1)).toEqual(Array(11).fill("\n"));
    expect(live.release).not.toHaveBeenCalled();
    live.response.accepts = false;
    await vi.advanceTimersByTimeAsync(INTERVAL);
    const blockedCount = live.response.chunks.length;
    live.publish({ type: "refresh", generation: 1 });
    await vi.advanceTimersByTimeAsync(INTERVAL * 2);
    expect(live.response.chunks).toHaveLength(blockedCount);
    live.response.accepts = true;
    live.response.drain();
    expect(JSON.parse(live.response.chunks.at(-1)!)).toEqual({
      index: 0,
      event: { type: "refresh", generation: 1 },
    });
  } finally {
    live.controller.dispose();
  }
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["dispose", "close", "transition", "terminal", "failure", "write-error"] as const)(
  "removes its keepalive and releases the exact stream on %s",
  async (kind) => {
    vi.useFakeTimers();
    const live = await opened();
    expect(vi.getTimerCount()).toBe(1);
    if (kind === "dispose") live.controller.dispose();
    else if (kind === "close") live.response.disconnect();
    else if (kind === "transition") await live.controller.closeForTransition();
    else if (kind === "terminal") live.publish({ type: "close", generation: 1 });
    else if (kind === "failure") live.controller.fail();
    else {
      live.response.throws = true;
      await vi.advanceTimersByTimeAsync(INTERVAL);
    }
    const count = live.response.chunks.length;
    await vi.advanceTimersByTimeAsync(INTERVAL * 2);
    expect(live.response.chunks).toHaveLength(count);
    expect(vi.getTimerCount()).toBe(0);
    expect(live.release).toHaveBeenCalledTimes(1);
    expect(live.unsubscribe).toHaveBeenCalledTimes(1);
  },
);

it("consumes empty keepalives without pinning a generation or changing query delivery", async () => {
  let wire!: ReadableStreamDefaultController<Uint8Array>;
  const events: QueryRefreshEvent[] = [];
  const transport = createHttpQueryRefreshTransport({
    fetch: async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            wire = controller;
          },
        }),
      ),
  });
  const attachment = transport.open(
    { binding: "binding" },
    {
      publish(event) {
        events.push(event);
      },
    },
  );
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  const send = (text: string) => wire.enqueue(new TextEncoder().encode(text));
  send('\n\n{"index":0,"event":{"type":"ready","generation":7}}\n\n');
  send('{"index":0,"event":{"type":"refresh","generation":7}}\n\n');
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(events).toEqual([
    { type: "ready", generation: 7 },
    { type: "refresh", generation: 7 },
  ]);
  send(" \n");
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(events.at(-1)).toMatchObject({
    type: "failure",
    generation: 7,
    failure: {
      code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
      repair: { params: { reason: "query-frame-unparseable" } },
    },
  });
  attachment.dispose();
  wire.close();
});
