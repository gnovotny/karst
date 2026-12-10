/**
 * Shared mutation serve-stage runner. Grammar: [args] →
 * NF invoke → writeDrain | recordSink.
 * Returns {@link ServeOutcome}; never writes a wire envelope.
 */
import type { EntityStatement } from "@karst/nf-core";
import type { ReleaseImageId } from "@karst/atlas";

import type { RouteEntry, VersionArtifact } from "./artifact.js";
import type { ApplicationRequestRecord } from "./application-transaction.js";
import { readTrustedApplicationWriteReject } from "./application-write-stage.js";
import { linkedMetersOf, type RequestMeter } from "./metering.js";
import { argsHash, checkArgs, type RequestCtx } from "./pipeline.js";
import { classifyOutcome, isAbortOutcome } from "./record-grammar.js";
import type { Meters, RequestPin, RequestRecord, TapeEntry } from "./record.js";
import { INTERP_FAULT, pinsOf, type NowPin } from "./serve-helpers.js";
import { moduleInvocationArguments } from "./residue-arguments.js";
import { buildServerCtx, createTapedFetchRow } from "./server-ctx.js";
import { readTrustedWriteReject, type ApplyOpsOptions } from "./write-stage.js";
import type { WriteOpSpec } from "./write-set.js";
import { WriteSet } from "./write-set.js";

/**
 * Adapter-bound write drain. The client is closed over by the
 * adapter — no bare `pg` on the runner surface.
 *
 * HTTP closes over the image-bound application writer.
 */
export type WriteDrain = (
  ops: readonly WriteOpSpec[],
  record: RequestRecord,
  opts: ApplyOpsOptions,
) => Promise<void>;

/** Append a fully-built request record (non-ok path, or empty-ops ok). */
type RecordSink = (record: ApplicationRequestRecord) => Promise<void>;

/**
 * Optional remap of a handler-vehicle coded outcome before record + ServeOutcome
 * Default identity. Record + ServeOutcome use the mapped code.
 */
type MapHandlerCode = (
  code: string,
  fault: "user" | "system",
) => { readonly code: string; readonly fault: "user" | "system" };

/** Host-injected NF invocation authority. */
export type LinkedInvoke = (
  route: Extract<RouteEntry["handler"], { readonly kind: "nf" }>,
  args: readonly unknown[],
  ctx: unknown,
  nowMs: number,
  requestId: string,
  me: RequestCtx["me"],
  pinned: {
    readonly v: string;
    readonly releaseImageId?: ReleaseImageId;
    readonly artifact?: VersionArtifact;
  },
) => Promise<unknown>;

/** Transaction-scoped mutation facets supplied by the ordinary HTTP adapter. */
interface ApplicationWorkFacets {
  readonly invokeLinked?: LinkedInvoke;
  readonly writeDrain: WriteDrain;
}

/**
 * Run the handler and its complete successful drain in one adapter-owned
 * application transaction. The callback must be allowed to reject: the runner
 * records that rejection only after the adapter has rolled the transaction back.
 */
type ApplicationWork = (
  work: (facets: ApplicationWorkFacets) => Promise<ServeOutcome>,
) => Promise<ServeOutcome>;

export interface ServeRunnerDeps {
  /** NF invoker; may instead arrive through `applicationWork` facets. */
  readonly invokeLinked?: LinkedInvoke;
  /** Per-request meter; caller constructs. */
  readonly meter: RequestMeter;
  readonly fetchRow: (entity: string, id: string) => Promise<Record<string, unknown> | null>;
  readonly entities: ReadonlyMap<string, EntityStatement>;
  /** Adapter-bound drain — never a shared default. */
  readonly writeDrain: WriteDrain;
  /** Ordinary no-shape HTTP only; shape retains its existing lane. */
  readonly applicationWork?: ApplicationWork;
  /**
   * Non-ok path and empty-ops ok records. OUTSIDE the mutation txn. Adapters
   * do NOT re-record after a ServeOutcome returns (`recorded: true` on non-ok).
   */
  readonly recordSink: RecordSink;
  readonly nowPin: NowPin;
  /** Host-issued mutation identity, normally the HTTP requestId. */
  readonly mutationId: string;
  /** `argsHash(args)` when the caller already computed it; otherwise the runner computes it. */
  readonly argsHash?: string;
  /** Pin provenance resolved at [pin] by the adapter. Default `{source:"default"}`
   *  — an adapter that predates pin-policy resolution stays default-pinned. */
  readonly pin?: RequestPin;
  /**
   * Optional handler-code remap. Default identity.
   */
  readonly mapHandlerCode?: MapHandlerCode;
}

/**
 * Resolve the A10 capture class for one request. Artifact dial
 * `route.capture === "full"` OR route path listed in the `FULL_CAPTURE_ROUTES`
 * env allowlist (comma-separated; default empty ⇒ nothing full-captures).
 */
function resolveCaptureClass(route: RouteEntry): "full" | undefined {
  if (route.capture === "full") return "full";
  const raw = process.env["FULL_CAPTURE_ROUTES"];
  if (raw === undefined || raw.length === 0) return undefined;
  for (const part of raw.split(",")) {
    if (part.trim() === route.path) return "full";
  }
  return undefined;
}

export type ServeOutcome =
  | {
      readonly kind: "ok";
      readonly value: unknown;
      readonly meters: Meters;
      readonly pins?: RequestRecord["pins"];
    }
  | {
      readonly kind: "reject";
      readonly code: string;
      readonly fault: "user" | "system";
      readonly message: string;
      readonly meters: Meters;
      readonly pins?: RequestRecord["pins"];
      /** Typed repair: handler `InvokeResult` (#75), or the package-private
       *  trusted write-conflict repair. Arbitrary write throws cannot ride. */
      readonly repair?: unknown;
      /** Display-string projection of an uncaught authored throw (KST_UNCAUGHT_THROW).
       *  Own field — `message` stays the code. Never the raw authored object. */
      readonly thrown?: string;
      /** Record already appended via recordSink (or in-txn for ok-with-ops). */
      readonly recorded: true;
    }
  | {
      readonly kind: "abort";
      readonly code: string;
      readonly fault: "user" | "system";
      readonly message: string;
      readonly meters: Meters;
      readonly pins?: RequestRecord["pins"];
      readonly repair?: unknown;
      readonly thrown?: string;
      readonly recorded: true;
    };

interface ServeFailure {
  code: string;
  fault: "user" | "system";
  message: string;
  repair?: unknown;
  thrown?: string;
}

const internalFailure = (): ServeFailure => ({
  code: "KST_UNCODED_INTERNAL_ERROR",
  fault: "system",
  message: "internal error",
});

/** Linked-worker diagnostics cross a serialization boundary as bounded plain data. */
function handlerFaultOf(err: unknown): ServeFailure {
  if (
    typeof err === "object" &&
    err !== null &&
    typeof (err as { code?: unknown }).code === "string"
  ) {
    const e = err as {
      code: string;
      fault?: unknown;
      message?: string;
      repair?: unknown;
      thrown?: unknown;
    };
    if (e.fault === "user" || e.fault === "system") {
      const repair = typeof e.repair === "object" && e.repair !== null ? e.repair : undefined;
      return {
        code: e.code,
        fault: e.fault,
        message: e.message ?? e.code,
        ...(repair === undefined ? {} : { repair }),
        ...(typeof e.thrown === "string" ? { thrown: e.thrown } : {}),
      };
    }
    // Linked workers serialize interpreter failures across their boundary, so
    // an InterpError arrives as a plain Error carrying only its reserved code.
    // Consult the shared registry, but do not trust arbitrary code-only throws:
    // authored/host values without a registered interpreter code remain the
    // uncoded system fallback below.
    const interpreterFault = Object.prototype.hasOwnProperty.call(INTERP_FAULT, e.code)
      ? INTERP_FAULT[e.code]
      : undefined;
    if (interpreterFault !== undefined) {
      return {
        code: e.code,
        fault: interpreterFault,
        message: e.message ?? e.code,
      };
    }
  }
  return internalFailure();
}

/** Write and adapter failures retain diagnostics only through package provenance. */
function trustedWriteFaultOf(err: unknown): ServeFailure {
  const trusted = readTrustedApplicationWriteReject(err) ?? readTrustedWriteReject(err);
  if (trusted === undefined) return internalFailure();
  return {
    code: trusted.code,
    fault: trusted.fault,
    message: trusted.message,
    ...(trusted.repair === undefined ? {} : { repair: trusted.repair }),
  };
}

interface WorkFailureDetails {
  readonly phase: "handler" | "write";
  readonly original: unknown;
}
const WORK_FAILURES = new WeakMap<object, WorkFailureDetails>();

function throwWorkFailure(error: unknown, phase: "handler" | "write"): never {
  // Fresh per occurrence: the same Error object may be thrown concurrently by
  // independent handler and write paths, or reused later by adapter code. The
  // private wrapper prevents phase state from attaching to that shared value.
  const wrapper = new Error();
  WORK_FAILURES.set(wrapper, Object.freeze({ phase, original: error }));
  throw wrapper;
}

function workFailureDetails(error: unknown): WorkFailureDetails | undefined {
  return (typeof error === "object" && error !== null) || typeof error === "function"
    ? WORK_FAILURES.get(error as object)
    : undefined;
}

/** Full-capture fields stamped only when captureClass is `"full"` (else absent). */
interface FullCaptureStamp {
  readonly captureClass: "full" | undefined;
  readonly args: unknown;
  readonly tape: readonly TapeEntry[];
}

function buildRecord(
  identity: RequestCtx,
  routePath: string,
  v: string,
  ah: string,
  meters: Meters,
  outcome: RequestRecord["outcome"],
  pins: RequestRecord["pins"] | undefined,
  pin: RequestPin,
  full?: FullCaptureStamp,
): ApplicationRequestRecord {
  return {
    requestId: identity.requestId,
    tenantId: identity.tenantId,
    route: routePath,
    v,
    meters,
    outcome,
    argsHash: ah,
    // Pin provenance: resolved at [pin] by the adapter; the
    // default is the degenerate case — v = serving version at entry.
    pin,
    ...(pins !== undefined ? { pins } : {}),
    // A10 §10.2: stamp capture/args/tape ONLY on full-capture requests so the
    // args-hash default stays byte-identical to today.
    ...(full?.captureClass === "full"
      ? { capture: "full" as const, args: full.args, tape: full.tape }
      : {}),
  };
}

/**
 * Shared mutation grammar for NF handlers.
 *
 * Does NOT: read headers, map HTTP status, construct ApplicationError, own transactions.
 * DOES: checkArgs → NF invoke → writeDrain | recordSink.
 *
 * **Args rule:** this runner ALWAYS `checkArgs`. HTTP `#handle` skips the
 * pre-check for `kind==="nf"` (module/auth still pre-check) so there is
 * never a double record on args reject.
 */
export async function runMutationServe(
  route: RouteEntry,
  identity: RequestCtx,
  args: unknown,
  pinned: {
    readonly v: string;
    readonly releaseImageId?: ReleaseImageId;
    readonly artifact?: VersionArtifact;
  },
  deps: ServeRunnerDeps,
): Promise<ServeOutcome> {
  const handler = route.handler;
  if (handler.kind !== "nf") {
    throw new Error('runMutationServe: route.handler.kind must be "nf"');
  }
  const ah = deps.argsHash ?? argsHash(args);
  const meter = deps.meter;
  const routePath = route.path;
  const requestPin: RequestPin = deps.pin ?? { source: "default" };

  // A10 capture class.
  const captureClass = resolveCaptureClass(route);
  const tape: TapeEntry[] = [];
  const fetchRow =
    captureClass === "full" ? createTapedFetchRow(deps.fetchRow, tape) : deps.fetchRow;
  const fullStamp = (): FullCaptureStamp => ({
    captureClass,
    args,
    tape,
  });

  // ── [args] ────────────────────────────────────────────────────────────────
  const ac = checkArgs(route, args);
  if ("code" in ac) {
    const pins = pinsOf(deps.nowPin);
    await deps.recordSink(
      buildRecord(
        identity,
        routePath,
        pinned.v,
        ah,
        meter.meters,
        classifyOutcome(ac.code, ac.fault),
        pins,
        requestPin,
        fullStamp(),
      ),
    );
    return {
      kind: "reject",
      code: ac.code,
      fault: ac.fault,
      message: ac.message,
      meters: meter.meters,
      ...(pins !== undefined ? { pins } : {}),
      recorded: true,
    };
  }

  // ── ctx composition root + write set the body enqueues into ───────────────
  const writeSet = new WriteSet(deps.entities);
  const ctx = buildServerCtx(identity, route.envelope, writeSet, {
    entities: deps.entities,
    fetchRow,
    pinNow: deps.nowPin.pinNow,
    mutationId: deps.mutationId,
  });
  // Freeze the membrane. Native modules and the interpreted
  // path both use ordinary Object.freeze; SES `harden` is gone with the residue
  // executor.
  Object.freeze(ctx);

  // ── [handler] + [write] ───────────────────────────────────────────────────
  // Every shared serve samples pinNow() at the handler stage. This makes
  // interpreted Date.now replayable even when the body does not call ctx.now().
  const invokeNowMs = deps.nowPin.pinNow();
  const executeWork = async (facets: ApplicationWorkFacets): Promise<ServeOutcome> => {
    let value: unknown;
    if (facets.invokeLinked === undefined) {
      throw new Error("runMutationServe: NF invoker required for an NF route");
    }
    try {
      let invoked: unknown;
      try {
        invoked = await facets.invokeLinked(
          handler,
          moduleInvocationArguments(route, args),
          ctx,
          invokeNowMs,
          identity.requestId,
          identity.me,
          pinned,
        );
      } catch (error) {
        const meters = linkedMetersOf(error);
        if (meters !== undefined) deps.meter.addLinkedInvocation(meters);
        throw error;
      }
      const meters = linkedMetersOf(invoked);
      if (meters !== undefined) deps.meter.addLinkedInvocation(meters);
      value = meters === undefined ? invoked : (invoked as { readonly value: unknown }).value;
    } catch (error) {
      throwWorkFailure(error, "handler");
    }

    // Snapshot pins AFTER invoke so body-time `ctx.now()` samples land on the
    // record (sampled ⇔ recorded). Pre-invoke snapshots are only for paths that
    // never reach the body.
    const pins = pinsOf(deps.nowPin);
    const ops = writeSet.ops;
    const record = buildRecord(
      identity,
      routePath,
      pinned.v,
      ah,
      meter.meters,
      "ok",
      pins,
      requestPin,
      fullStamp(),
    );
    if (ops.length === 0 && deps.applicationWork === undefined) {
      await deps.recordSink(record);
    } else {
      try {
        await facets.writeDrain(ops, record, {
          entities: [...deps.entities.values()],
        });
      } catch (error) {
        throwWorkFailure(error, "write");
      }
    }

    return {
      kind: "ok",
      value,
      meters: meter.meters,
      ...(pins !== undefined ? { pins } : {}),
    };
  };

  try {
    return deps.applicationWork === undefined
      ? await executeWork({
          ...(deps.invokeLinked === undefined ? {} : { invokeLinked: deps.invokeLinked }),
          writeDrain: deps.writeDrain,
        })
      : await deps.applicationWork((facets) => executeWork(facets));
  } catch (error) {
    const workFailure = workFailureDetails(error);
    const phase = workFailure?.phase;
    const original = workFailure === undefined ? error : workFailure.original;
    const failure =
      workFailure?.phase === "handler" ? handlerFaultOf(original) : trustedWriteFaultOf(original);
    const mapped =
      phase === "handler"
        ? (deps.mapHandlerCode?.(failure.code, failure.fault) ?? {
            code: failure.code,
            fault: failure.fault,
          })
        : { code: failure.code, fault: failure.fault };
    const repair =
      failure.repair !== undefined && mapped.code === failure.code
        ? { repair: failure.repair }
        : {};
    const thrown =
      phase === "handler" && typeof failure.thrown === "string" && mapped.code === failure.code
        ? { thrown: failure.thrown }
        : {};
    const pins = pinsOf(deps.nowPin);
    await deps.recordSink(
      buildRecord(
        identity,
        routePath,
        pinned.v,
        ah,
        meter.meters,
        classifyOutcome(mapped.code, mapped.fault),
        pins,
        requestPin,
        fullStamp(),
      ),
    );
    const outcome = {
      code: mapped.code,
      fault: mapped.fault,
      message: phase === "handler" ? mapped.code : failure.message,
      meters: meter.meters,
      ...(pins !== undefined ? { pins } : {}),
      ...repair,
      ...thrown,
      recorded: true as const,
    };
    return isAbortOutcome(mapped.code, mapped.fault)
      ? { kind: "abort", ...outcome }
      : { kind: "reject", ...outcome };
  }
}
