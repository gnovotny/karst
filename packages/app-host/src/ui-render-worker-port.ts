/**
 * Production {@link UiRenderPortV1}: the admitted UI render runs in the image's permissive
 * module-executor Worker and every server read crosses back to the host's read-only snapshot path.
 *
 * Pending bindings: a read that mints a query binding hands it to the lease
 * synchronously when the host answer arrives, before the value can reach the document, so a
 * browser that attaches after the 15 s snapshot grace still finds it. A read that settles after
 * cancellation is not retained; its snapshot keeps only its own short lease. Retained bindings
 * stay lease-owned while the document streams: transfer happens at browser installation.
 */
import type { UiRenderReadCallV1, UiRenderReadResultV1 } from "@karst/client-compiler/ui-render";

import type { ModuleUiRenderOutcome, ModuleUiRenderRequest } from "./module-executor.js";
import { boundUiPlanV1, UI_DELIVERY_BOUNDS_V1, type SsrEvidenceCarriedV1 } from "@karst/atlas";

import type {
  UiFrameRefreshRequestV1,
  UiFrameRefreshResultV1,
  UiFrameRenderPortV1,
  UiFrameTargetV1,
  UiLevelSearchRequestV1,
  UiRenderRequestV1,
  UiRenderResultV1,
} from "./ui-render-port.js";

/** The executor's native producer callback is awaited after every record. */
export interface ModuleUiFrameRequestV1 {
  readonly url: string;
  readonly target: UiFrameTargetV1;
  readonly frameId: string;
  readonly version: number;
  readonly signal: AbortSignal;
  readonly deadline: AbortSignal;
  /** Record server observation evidence under `attempt` (the delivery id). */
  readonly observation?: { readonly attempt: string };
  onRecord(nativeRecord: unknown, observation?: SsrEvidenceCarriedV1): Promise<void>;
  read(call: UiRenderReadCallV1): Promise<UiRenderReadResultV1>;
}

/** The host's exact `/_server` envelope plus the binding it minted, if any. */
export interface UiRenderHostReadV1 extends UiRenderReadResultV1 {
  readonly bindingHandle?: string;
}

export interface UiRenderWorkerPortInputV1 {
  readonly executor: {
    renderUi(version: string, request: ModuleUiRenderRequest): Promise<ModuleUiRenderOutcome>;
    renderUiFrame?(
      version: string,
      request: ModuleUiFrameRequestV1,
    ): Promise<UiFrameRefreshResultV1>;
    levelSearchUi?(
      version: string,
      request: Readonly<{ url: string; routeIds: readonly string[] }>,
    ): Promise<Readonly<Record<string, unknown>> | undefined>;
  };
  /** `signal` ends with the render: an obsolete read stops and releases its snapshot. */
  read(
    request: UiRenderRequestV1,
    call: UiRenderReadCallV1,
    signal: AbortSignal,
  ): Promise<UiRenderHostReadV1>;
  readFrame?(
    request: UiFrameRefreshRequestV1,
    call: UiRenderReadCallV1,
    signal: AbortSignal,
  ): Promise<UiRenderHostReadV1>;
}

function cancelledRead(): Error {
  return Object.assign(new Error("UI render read cancelled"), { name: "UiRenderCancelled" });
}

function bindingRetentionFailed(): Error {
  return Object.assign(
    new Error(
      "KST_SSR_SERVER_READ_FAILED: UI render read invariant failed: binding-retention-failed",
    ),
    {
      code: "KST_SSR_SERVER_READ_FAILED",
      fault: "system",
      repair: Object.freeze({
        id: "report-system-fault",
        params: Object.freeze({ reason: "binding-retention-failed" }),
      }),
    },
  );
}

function selectedTarget(request: UiFrameRefreshRequestV1): boolean {
  const { plan } = request.uiPlan;
  if (request.target.kind === "entry") return plan.entry.server !== null;
  if (request.target.kind === "route-level") {
    const { routeId } = request.target;
    return (
      plan.routes?.some((route) => route.routeId === routeId && route.render === "server") === true
    );
  }
  const target = request.target.occurrence;
  return plan.regions.some(
    ({ occurrence }) =>
      occurrence.entryKey === target.entryKey &&
      occurrence.declarationSlot === target.declarationSlot &&
      occurrence.siteId === target.siteId &&
      occurrence.kind === target.kind,
  );
}

const refused = (
  reason: Extract<UiFrameRefreshResultV1, { kind: "refused" }>["reason"],
): UiFrameRefreshResultV1 => Object.freeze({ kind: "refused", reason });

export function createUiRenderWorkerPortV1(input: UiRenderWorkerPortInputV1): UiFrameRenderPortV1 {
  return Object.freeze({
    async render(request: UiRenderRequestV1): Promise<UiRenderResultV1> {
      if (request.signal.aborted) return Object.freeze({ kind: "cancelled" as const });
      // A read that completes after the render settled (cancel, deadline, failure) mints a binding
      // no document carries: it is never retained and keeps only its own short lease.
      let settled = false;
      const outcome = await input.executor.renderUi(request.releaseImageId, {
        url: request.url,
        hydration: request.hydration,
        // Every bootstrap render records evidence under its attempt.
        observation: { attempt: request.attemptId },
        signal: request.signal,
        deadline: request.deadline,
        onShell: (html, facts, observation) =>
          observation === undefined
            ? request.emit.shell(html, facts)
            : request.emit.shell(html, facts, observation),
        onChunk: (html, observation) =>
          observation === undefined
            ? request.emit.chunk(html)
            : request.emit.chunk(html, observation),
        read: async (call) => {
          if (request.signal.aborted) throw cancelledRead();
          const result = await input.read(request, call, request.signal);
          if (result.bindingHandle !== undefined && !request.signal.aborted && !settled) {
            try {
              request.retainQueryBinding(result.bindingHandle);
            } catch {
              // The value must not reach the document without its binding: a system fault, never
              // an authored failure a client render could recover.
              throw bindingRetentionFailed();
            }
          }
          return Object.freeze({
            status: result.status,
            headers: result.headers,
            body: result.body,
          });
        },
      });
      settled = true;
      return outcome;
    },
    async levelSearch(
      request: UiLevelSearchRequestV1,
    ): Promise<Readonly<Record<string, unknown>> | undefined> {
      try {
        boundUiPlanV1(request.uiPlan);
      } catch {
        return undefined;
      }
      if (
        request.releaseImageId !== request.uiPlan.imageId ||
        request.releaseImageId !== request.pinned.releaseImageId
      ) {
        return undefined;
      }
      const { plan } = request.uiPlan;
      if (
        request.routeIds.some(
          (routeId) =>
            plan.routes?.some((route) => route.routeId === routeId && route.search) !== true,
        )
      ) {
        return undefined;
      }
      if (input.executor.levelSearchUi === undefined) return undefined;
      const values = await input.executor.levelSearchUi(request.releaseImageId, {
        url: request.url,
        routeIds: request.routeIds,
      });
      if (
        values === undefined ||
        request.routeIds.some((routeId) => !Object.hasOwn(values, routeId))
      )
        return undefined;
      return values;
    },
    async refreshFrame(request: UiFrameRefreshRequestV1): Promise<UiFrameRefreshResultV1> {
      try {
        boundUiPlanV1(request.uiPlan);
      } catch {
        return refused("image-binding");
      }
      if (
        request.releaseImageId !== request.uiPlan.imageId ||
        request.releaseImageId !== request.pinned.releaseImageId
      )
        return refused("image-binding");
      if (!selectedTarget(request)) return refused("invalid-target");
      if (
        request.frameId.length === 0 ||
        request.frameId.length > 256 ||
        !Number.isSafeInteger(request.version) ||
        request.version < 0
      )
        return refused("invalid-frame");
      if (request.signal.aborted) return Object.freeze({ kind: "cancelled" });
      if (request.deadline.aborted) return Object.freeze({ kind: "deadline" });
      if (input.executor.renderUiFrame === undefined || input.readFrame === undefined)
        return refused("worker-failed");

      const abort = new AbortController();
      const deadline = new AbortController();
      let settled = false;
      let count = 0;
      let bytes = 0;
      let failure: UiFrameRefreshResultV1 | undefined;
      let stop!: (result: UiFrameRefreshResultV1) => void;
      const stopped = new Promise<UiFrameRefreshResultV1>((resolve) => {
        stop = resolve;
      });
      const halt = (result: UiFrameRefreshResultV1): void => {
        if (failure !== undefined) return;
        failure = result;
        abort.abort();
        deadline.abort();
        stop(result);
      };
      const onAbort = (): void => halt(Object.freeze({ kind: "cancelled" }));
      const onDeadline = (): void => halt(Object.freeze({ kind: "deadline" }));
      request.signal.addEventListener("abort", onAbort, { once: true });
      request.deadline.addEventListener("abort", onDeadline, { once: true });
      const timer = setTimeout(onDeadline, UI_DELIVERY_BOUNDS_V1.deadlineMs);
      timer.unref?.();
      if (request.signal.aborted) onAbort();
      else if (request.deadline.aborted) onDeadline();
      let lastRecord = Promise.resolve();
      const onRecord = (
        nativeRecord: unknown,
        observation?: SsrEvidenceCarriedV1,
      ): Promise<void> => {
        const next = lastRecord.then(async () => {
          if (settled || failure !== undefined) throw cancelledRead();
          let encoded: string | undefined;
          try {
            encoded = JSON.stringify(nativeRecord);
          } catch {
            /* A native record must be JSON data. */
          }
          const size = encoded === undefined ? -1 : Buffer.byteLength(encoded);
          if (
            size < 0 ||
            size > UI_DELIVERY_BOUNDS_V1.nativeRecordBytes ||
            count + 1 > UI_DELIVERY_BOUNDS_V1.records ||
            bytes + size > UI_DELIVERY_BOUNDS_V1.answerBytes
          ) {
            halt(refused("record-limit"));
            throw new Error("Frame record exceeds its bound");
          }
          count += 1;
          bytes += size;
          try {
            if (observation === undefined) await request.emit.record(nativeRecord);
            else await request.emit.record(nativeRecord, observation);
          } catch (error) {
            halt(refused("sink-failed"));
            throw error;
          }
        });
        lastRecord = next.catch(() => undefined);
        return next;
      };
      const producer = input.executor
        .renderUiFrame(request.releaseImageId, {
          url: request.url,
          target: request.target,
          frameId: request.frameId,
          version: request.version,
          signal: abort.signal,
          deadline: deadline.signal,
          observation: { attempt: request.deliveryId },
          onRecord,
          read: async (call) => {
            if (failure !== undefined) throw cancelledRead();
            // `abort` covers retirement, the deadline and a halted producer.
            const result = await input.readFrame!(request, call, abort.signal);
            if (failure !== undefined) throw cancelledRead();
            if (result.bindingHandle !== undefined)
              request.retainQueryBinding(result.bindingHandle);
            return Object.freeze({
              status: result.status,
              headers: result.headers,
              body: result.body,
            });
          },
        })
        .then(
          async (result) => {
            await lastRecord;
            return result;
          },
          () => refused("worker-failed"),
        );
      try {
        const result = await Promise.race([producer, stopped]);
        settled = true;
        return failure ?? result;
      } finally {
        settled = true;
        clearTimeout(timer);
        request.signal.removeEventListener("abort", onAbort);
        request.deadline.removeEventListener("abort", onDeadline);
        abort.abort();
        deadline.abort();
      }
    },
  });
}
