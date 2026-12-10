/**
 * Pending ownership through the production render port: a binding a render read
 * mints is retained synchronously on arrival and outlives the 15 s snapshot grace; a read that
 * settles after cancellation is not retained and expires on the normal grace.
 */
import { afterEach, describe, expect, test, vi } from "vitest";

import type { UiRenderReadCallV1 } from "@karst/client-compiler/ui-render";

import type { ModuleUiRenderOutcome, ModuleUiRenderRequest } from "../src/module-executor.js";
import { createQueryRefreshBindingRegistry } from "../src/query-refresh-binding.js";
import { createQueryRefreshRecovery } from "../src/query-refresh-recovery.js";
import type { PinnedVersion } from "../src/serving-state.js";
import type { UiBootstrapAttemptIdV1 } from "../src/ui-bootstrap-protocol.js";
import type { UiRenderRequestV1 } from "../src/ui-render-port.js";
import { createUiRenderWorkerPortV1 } from "../src/ui-render-worker-port.js";
import { CURSOR_STREAM_ID, recoveryIdentity } from "./query-refresh-recovery-support.js";

/** The production snapshot disconnect grace. */
const GRACE_MS = 15_000;

afterEach(() => {
  vi.useRealTimers();
});

function harness() {
  const registry = createQueryRefreshBindingRegistry();
  const recovery = createQueryRefreshRecovery(
    {
      markAllDirty: () => undefined,
      lookup: (handle) => registry.lookup(handle),
      scanBinding: () => Promise.resolve(undefined),
      disposeExpired(handle) {
        registry.dispose(handle);
      },
    },
    0,
    GRACE_MS,
  );
  /** What the host snapshot producer does per read: mint, then arm the pending-attachment lease. */
  const mint = (sessionId: string): string => {
    const binding = registry.mint(
      recoveryIdentity({ sessionId }),
      { streamId: CURSOR_STREAM_ID, position: "0" },
      Object.freeze({ kind: "unknown" as const }),
    );
    recovery.armPendingAttachment(binding.handle);
    return binding.handle;
  };
  return { registry, recovery, mint };
}

function request(overrides: Partial<UiRenderRequestV1>): UiRenderRequestV1 {
  return {
    attemptId: `pba1_${"b".repeat(32)}` as UiBootstrapAttemptIdV1,
    releaseImageId: "b3:image" as UiRenderRequestV1["releaseImageId"],
    pinned: {} as PinnedVersion,
    uiPlan: {} as UiRenderRequestV1["uiPlan"],
    url: "http://127.0.0.1:4100/",
    session: undefined,
    me: null,
    scope: null,
    hydration: { renderId: "t", clientOnlySlots: [], derivedRegions: [] },
    signal: new AbortController().signal,
    deadline: new AbortController().signal,
    emit: { shell: () => undefined, chunk: () => undefined },
    retainQueryBinding: () => undefined,
    ...overrides,
  };
}

const CALL: UiRenderReadCallV1 = {
  serverReferenceId: "ref",
  args: ["x"],
  queryKey: 'summary["x"]',
};

/**
 * Stand-in for the Worker: sends the shell first, so each read is a delayed section's read after
 * the document started streaming, then completes.
 */
function executorReading(calls: readonly UiRenderReadCallV1[]) {
  return {
    async renderUi(
      _version: string,
      render: ModuleUiRenderRequest,
    ): Promise<ModuleUiRenderOutcome> {
      render.onShell('<main><template id="pl-t0"></template></main>', {
        routeId: null,
        hydrationScript: "",
        headHtml: "",
      });
      for (const call of calls) {
        try {
          await render.read(call);
        } catch {
          return { kind: "cancelled" };
        }
      }
      return render.signal.aborted
        ? { kind: "cancelled" }
        : { kind: "complete", failedFragments: [], handledErrors: [] };
    },
  };
}

describe("SSR render port pending bindings", () => {
  test("a binding minted by a delayed section's read is retained past the 15 s grace; an unretained one expires", async () => {
    vi.useFakeTimers();
    const { registry, recovery, mint } = harness();
    const releases: (() => void)[] = [];
    const shells: string[] = [];
    let minted = "";
    const port = createUiRenderWorkerPortV1({
      executor: executorReading([CALL]),
      read: async () => {
        minted = mint("retained");
        return { status: 200, headers: [], body: new Uint8Array(), bindingHandle: minted };
      },
    });
    const outcome = await port.render(
      request({
        emit: {
          shell: (html) => {
            shells.push(html);
          },
          chunk: () => undefined,
        },
        retainQueryBinding: (handle) => {
          releases.push(recovery.retainPending(handle));
        },
      }),
    );
    expect(outcome.kind).toBe("complete");
    expect(shells).toHaveLength(1);
    const control = mint("control");

    await vi.advanceTimersByTimeAsync(GRACE_MS + 1_000);
    expect(registry.lookup(control)).toBeUndefined();
    expect(registry.lookup(minted)).toBeDefined();
    await vi.advanceTimersByTimeAsync(10 * GRACE_MS);
    expect(registry.lookup(minted)).toBeDefined();

    // The lease ends (browser attached elsewhere or lifetime over): the normal grace restarts.
    releases.splice(0).forEach((release) => release());
    await vi.advanceTimersByTimeAsync(GRACE_MS + 1_000);
    expect(registry.lookup(minted)).toBeUndefined();
    recovery.dispose();
  });

  test("an aborted render never retains a binding its host read minted after the abort", async () => {
    vi.useFakeTimers();
    const { registry, recovery, mint } = harness();
    const controller = new AbortController();
    const retained: string[] = [];
    let minted = "";
    const port = createUiRenderWorkerPortV1({
      executor: executorReading([CALL]),
      read: async () => {
        controller.abort();
        minted = mint("aborted");
        return { status: 200, headers: [], body: new Uint8Array(), bindingHandle: minted };
      },
    });
    const outcome = await port.render(
      request({
        signal: controller.signal,
        retainQueryBinding: (handle) => {
          retained.push(handle);
          recovery.retainPending(handle);
        },
      }),
    );
    expect(outcome).toEqual({ kind: "cancelled" });
    expect(retained).toEqual([]);
    await vi.advanceTimersByTimeAsync(GRACE_MS + 1_000);
    expect(registry.lookup(minted)).toBeUndefined();
    recovery.dispose();
  });
});
