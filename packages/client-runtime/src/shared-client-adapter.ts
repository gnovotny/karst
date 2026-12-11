/**
 * Client interpreter adapter. Runs one
 * qualified client projection (application or program) through the shared evaluator's relaxed
 * crossings and projects its JSX onto the exact `@solidjs/web` runtime the page
 * already runs. Promoted from the probe adapter.
 *
 * Solid runtime. Every runtime call goes through `clientSolidWebOf(library)`:
 * the served library namespace the installed image reports, whose exports are
 * the functions compiled application code calls. Nothing here imports Solid,
 * so no second runtime copy can exist.
 *
 * Entry. Every host-to-interpreted call is one entry with one fresh
 * synchronous frame: a component render (`component`), an evaluator-minted
 * read such as an insert thunk, effect compute, prop getter or condition
 * (`read`), and a host call of an exposed interpreted closure such as an event
 * handler, `For` row callback or retained callback (`callback`). Each frame
 * shares the instance's fuel, allocation and execution-time budget from
 * `invocationResources` until a host timer runs. Microtasks cannot replenish
 * it (#1014). Frames still have a finite `nowMs` and no async carrier: the frame
 * ends when the call returns, and suspension time is not charged. Module
 * initialization runs under `activationResources`.
 *
 * Component containment. The application supplies `onComponentError`: each component
 * gets a host boundary. When an authored `Errored` encloses it, an authored render failure
 * goes to that `Errored` with its source, as in stock Solid (`component-error-handoff.ts`);
 * otherwise the host boundary reports it and shows a local fallback.
 * A KST_UNBOUND_IDENTIFIER_AT_RUNTIME or KST_INTERPRETED_FORM_UNSUPPORTED abort stops the failing expression without retiring the instance.
 * A changed component version retries the render; failures during update still roll back,
 * also under an authored `Errored`.
 *
 * Aborts. Other interpreter aborts (fuel, depth, cancellation and deadline,
 * allocation, retirement, identity, and every `InterpreterHostAbort`) never render
 * as authored errors. The entry that sees one, or the JSX host that throws
 * one outside any entry (a component `ref` a native component applies later),
 * stops the instance and reports it before rethrowing. From then on every
 * entry refuses with the instance's stop abort without running interpreted
 * code, and an entry that returns after a stop set during it throws that abort
 * instead of returning, so no interpreted fallback runs for an abort; a static
 * or application fallback may be built and is disposed before paint. The
 * instance's own root carries a host error boundary: whatever escapes the
 * interpreted code (the abort, or an ordinary error no authored boundary caught,
 * KST_PROGRAM_CLIENT_INSTANCE_STOPPED `uncaught-error`) stops there instead of reaching application
 * boundaries or halting the document's reactive system, and the root is
 * disposed at the next microtask. Ordinary authored and host errors keep
 * their identity and still reach authored `Errored` boundaries, also from a child
 * component's render (Component containment). A user-fault
 * cause reports KST_PROGRAM_CLIENT_INSTANCE_STOPPED; a system-fault cause (KST_PROGRAM_CLIENT_BINDING_MISSING-KST_PROGRAM_CLIENT_RENDER_REFUSED, KST_PROGRAM_CROSS_HOST_RESOLVER_MISSING, or an
 * interpreter code whose row is `system`, such as KST_INTERPRETER_EVALUATION_INVALID or KST_RELAXED_VALUE_AT_STRICT_CROSSING) reports its own
 * system diagnostic, since one code has one fault.
 *
 * Disposal. Solid's owner walk has no try/catch: one throwing cleanup skips
 * every later one and leaves the DOM in place. While the instance's root is
 * disposing (by `dispose()`, or by an application owner disposing its parent),
 * every entry runs, and a throw from it (an authored error, or an abort) is
 * recorded instead of propagated, so the walk completes; the first recorded
 * throw is reported afterwards (KST_PROGRAM_CLIENT_INSTANCE_STOPPED `cleanup-failed`, or its system
 * diagnostic). After disposal the interpreted instance is retired: a held
 * host-side closure entered later throws KST_INTERPRETER_EVALUATION_INVALID (`interpreter instance is
 * retired`) to its caller and runs no interpreted code.
 *
 * DOM projection. Positions are classified by the evaluator with the
 * installed compiler's dynamic-expression rules and
 * mapped here to the runtime calls compiled Solid emits (babel plugin at
 * solidjs/solid@9a29b1a07aa3e06ee32afd1fc4c18414b4a558bb, `dom/element.ts`,
 * `dom/template.ts`, `shared/component.ts`). A template is built once per
 * static skeleton and cloned, then bound in compiled order: pre-order per
 * element (refs and events first, then one-shot attributes), children in
 * document order, and every dynamic attribute of the template in one batched
 * effect. Delegated events are registered once at instantiation, from the
 * record's own JSX, as compiled modules register theirs at load.
 *
 * Client only. Under an active Solid hydration context every entry refuses
 * (KST_PROGRAM_CLIENT_RENDER_REFUSED `hydration-active`) instead of claiming server nodes.
 *
 * In-place update. Every live instance of a
 * module-level component renders through one indirection the adapter owns
 * (the solid-refresh pattern): a memo that reads the component's version
 * signal and calls the component untracked, so bumping the version re-runs
 * the body under a fresh child owner of the same parent and disposes the
 * previous run. `update` rebinds changed declarations in place
 * (`prepareSharedInstanceUpdate`), bumps the versions of changed components
 * only, and flushes. `createSignal` / `createStore` calls a run makes are
 * matched only by verified source occurrence and unique runtime instance;
 * a match returns the previous pair itself (plain signals and stores are
 * unowned in Solid 2, so the previous run's disposal leaves them intact).
 * Instances a re-running component creates synchronously match its previous
 * children only by verified source occurrence within that runtime parent. If any re-run fails,
 * every changed declaration reverts and the affected instances re-run with
 * the running revision's bodies; the failed attempt does not stop the
 * instance.
 */
import {
  ALLOC_COST,
  INTERPRETER_ORIGIN_NF_READER,
  childAt,
  childCount,
  mapChildren,
  type DecodedNfUnitV1,
  type NfRecordView,
  type NfRecordV1,
  type RelaxedNfExecutionProfile,
  type MeteredResourcePosture,
  forEachRuntimeChild,
  NfUnitError,
  nfUnitDiagnostic,
  nfQueryReadSiteV1,
  type NormNode,
  type NormNodeOf,
  type SharedHostBinding,
} from "@karst/nf-core";
import {
  Arrow,
  Attr,
  BoolLit,
  Call,
  ComponentDecl,
  Element,
  FunctionLike,
  Ident,
  Member,
  Param,
  ParamList,
  VarDecl,
} from "@karst/nf-core/nodes";
import {
  FuelMeter,
  INTERP_CODE_FAULT,
  InterpError,
  isCallableHandleDiagnostic,
  isContinuationRefusal,
  isRetiredCallRefusal,
  isInterpError,
  isJsxComponentTag,
  isInterpreterHostAbort,
  isUpdateGuardAbort,
  relaxedAmbientTable,
  mintInterpreterHostAbort,
  readRelaxedAmbientEnvironment,
  readRelaxedAmbientHostValues,
  runtimeErrorOrigin,
  retiredLifetimeOf,
  type AllocHook,
  type Closure,
  type ExternalExportSlot,
  type InvocationFrame,
  type InstanceEnvironment,
  type InterpreterDeclarationRef,
  type InterpreterHostAbort,
  type RelaxedInterpreterInstance,
  type RelaxedInstanceUpdate,
  type RelaxedInstanceUpdateRefusalReason,
  type RelaxedRunLifetime,
  type RelaxedAttachmentHooks,
  type RelaxedElementScope,
  type RelaxedJsxHost,
  type RelaxedJsxProp,
  type RelaxedJsxValue,
  type RelaxedSourceOccurrence,
} from "@karst/nf-interpreter/evaluator";
import {
  admitNfRecordView,
  admittedNfClaimOwnerV1,
  createNfHostUnitStore,
  createSharedHostBindingRegistry,
  instantiateSharedInterpreter,
  planSharedInstanceUpdate,
  prepareSharedInstanceUpdate,
  probeSharedInstanceUpdate,
  keepNfHostUnitValue,
  nfHostUnitValue,
  qualifyNfRecordForHost,
  type NfHostUnitStore,
  type QualifiedSharedNfExecution,
  type SharedActivation,
  type SharedHostBindingRegistry,
  type SharedInstanceUpdatePlan,
} from "@karst/nf-interpreter";
import { workCount, workTimed } from "@karst/crypto/work";
import {
  boundedCauseMessage,
  containedFaultCause,
  isManagedQueryFailure,
  isUnavailableReadFailure,
  serverCodeFaultOf,
} from "./execution-error";
import { unavailableReadFallback } from "./read-availability";
import {
  crossHostAbort,
  type InterpreterActivation,
  type CrossHostAbortDiagnostic,
} from "@karst/nf-interpreter/shared-instance";

import {
  boundaryKey,
  ClaimantBoundary,
  isParked,
  type BoundaryRuntime,
  type KernelBoundary,
} from "./claimant-boundary";
import { contextLedgerOf, retargetContexts, type SetContextHook } from "./context-retarget";
import {
  authoredErrorBoundaryEncloses,
  kernelBoundaryOf,
  markAutomaticErrorBoundary,
  markSystemErrorBoundary,
} from "./component-error-handoff";
import type {
  ProgramClientBindingDiagnostic,
  ProgramClientHostDiagnostic,
} from "./program-client-binding";
import {
  bindInterpreterUnitSourceOriginsV1,
  composeInterpreterSourceOriginsFromUnitsV1,
  interpreterSourceOriginForCallV1,
  interpreterSourceOriginForOccurrenceV1,
  moduleScopeBindingName,
  moduleScopeSlot,
  retainedInterpreterSourceOriginsV1,
  verifyInterpreterStateCorrespondenceV1,
  type InterpreterSourceOriginsV1,
  type AuthoredSiteRef,
  type AuthoredSiteRosterRow,
  type InstanceMountV1,
  type InterpreterUnitSourceOriginsV1,
  type InterpreterRecordCorrespondenceV1,
  type InterpreterStateCorrespondenceV1,
  type NfRecordId,
  type NfUnitId,
  type ObservationReleaseV1,
  type SlotId,
} from "@karst/atlas";
import type {
  InterpretedSlotPorts,
  InterpretedSlotRegistration,
  InterpretedSlotSuccessor,
} from "./interpreted-slot-successor";
import {
  type InterpretedAttachmentElementV1,
  type InterpretedAttachmentHostV1,
  type InterpretedAttachmentRegistryV1,
  type InterpretedSkeletonParentV1,
} from "./interpreted-attachment-registry";
import { indexOccurrenceUnits, occurrenceRowOf, unitRowsOf } from "./occurrence-rows";
import {
  createObservationTracker,
  mountWrittenUse,
  observationSitesOf,
  type ObservationFrame,
  type ObservationSource,
  type PageObservationRuntime,
  type Tracker,
  OBSERVATION_FRAME,
} from "./page-observation";
// Import cycle (both directions are call-time only): the install operation stages the application
// graph that `application-client.ts` owns, and that graph instantiates through this adapter.
import {
  interpretedEntryBody,
  interpretedGraphOf,
  interpretedReadKey,
  type ApplicationClientContribution,
  type ClientManagedQueryReads,
  type ClientStore,
  type ApplicationNativeActionBinding,
  type ApplicationNativeQueryBinding,
  type ApplicationNativeReadBinding,
} from "./application-client";
import { FALLBACK_INLINE_STYLE } from "./fallback-style";

/** A diagnostic a stop can report: the adapter's own, or a system cause's (binding, cross-host). */
export type ClientInterpreterStopCauseDiagnostic =
  | ClientInterpreterAdapterDiagnostic
  | ProgramClientBindingDiagnostic
  | CrossHostAbortDiagnostic
  | ClientInterpreterRuntimeDiagnostic;

/**
 * A system-fault stop caused by the installed client runtime's own coded fault
 * (for example KST_SITE_IDENTITY_CORRESPONDENCE_INVALID), reported as that fault (`reason` its params' reason,
 * else its code).
 */
export interface ClientInterpreterRuntimeDiagnostic {
  readonly code: `KST_${string}`;
  readonly fault: "system";
  readonly reason: string;
  readonly repair: { readonly id: string; readonly params: Readonly<Record<string, unknown>> };
}

/** Recognizes the installed client runtime's coded faults (`ProgramClientImagePort.hostDiagnostic`). */
export type ClientInterpreterHostDiagnosticReader = (
  error: unknown,
) => ProgramClientHostDiagnostic | undefined;

type Dynamic = Extract<RelaxedJsxValue, { readonly kind: "dynamic" }>;
type Condition = NonNullable<Dynamic["condition"]>;
type ConditionBranch = Condition["whenTrue"];
type AnyFn = (...args: unknown[]) => unknown;

// ── Diagnostics ──────────────────────────────────────────────────────────────

export type ClientInterpreterRenderReason =
  | "hydration-active"
  | "entry-missing"
  | "library-incomplete"
  /** Raised by `@karst/client-runtime/image`'s `Program` mount: the page installs no host. */
  | "host-missing"
  | "adapter-invariant"
  | "system-abort";

export type ClientInterpreterJsxFormReason =
  | "children-attribute"
  | "text-content-with-children"
  | "ref-not-assignable"
  | "component-not-callable";

export type ClientInterpreterResourceReason = "allocation-exhausted" | "deadline-exceeded";

export type ClientInterpreterStopReason =
  | "startup-failed"
  | "aborted"
  | "uncaught-error"
  | "cleanup-failed";

export type ClientInterpreterAdapterDiagnostic =
  | {
      readonly code: "KST_PROGRAM_CLIENT_RENDER_REFUSED";
      readonly fault: "system";
      readonly reason: ClientInterpreterRenderReason;
      readonly repair: {
        readonly id: "report-system-fault";
        readonly params: {
          readonly reason: ClientInterpreterRenderReason;
          readonly detail: string;
        };
      };
    }
  | {
      readonly code: "KST_PROGRAM_CLIENT_JSX_UNSUPPORTED";
      readonly fault: "user";
      readonly reason: ClientInterpreterJsxFormReason;
      readonly repair: {
        readonly id: "rewrite-unsupported-program-form";
        readonly params: { readonly reason: ClientInterpreterJsxFormReason; readonly tag: string };
      };
    }
  | {
      readonly code: "KST_PROGRAM_CLIENT_RESOURCES_EXHAUSTED";
      readonly fault: "user";
      readonly reason: ClientInterpreterResourceReason;
      readonly repair: {
        readonly id: "reduce-iteration-or-split-node";
        readonly params: {
          readonly reason: ClientInterpreterResourceReason;
          readonly budget: number;
        };
      };
    }
  | {
      readonly code: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED";
      readonly fault: "user";
      readonly reason: ClientInterpreterStopReason;
      readonly repair: {
        readonly id: "resubmit-program";
        readonly params: {
          readonly reason: ClientInterpreterStopReason;
          readonly activationId: string;
          readonly programRevisionId: string;
          readonly causeCode: string | null;
        };
      };
    };

export type ClientInterpreterUpdateRefusalReason =
  | "activation-mismatch"
  | "preview-basis-mismatch"
  | "image-mismatch"
  | "instance-inactive"
  | "update-in-progress"
  | "state-origin-ambiguous";

export type ClientInterpreterUpdateUnsupportedReason =
  | RelaxedInstanceUpdateRefusalReason
  | "profile-changed"
  | "entry-removed";

export type ClientInterpreterUpdateFailureReason =
  | "component-failed"
  | "rebind-failed"
  | "removed-component-live"
  | "replaced-component-live";

/**
 * In-place update diagnostics. KST_INTERPRETED_CLIENT_UPDATE_REFUSED: the host asked
 * for an update this instance cannot take (another activation or image, an
 * instance not running, an update already running). KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE: the target
 * revision cannot be applied in place (a different module set, non-declaration
 * module statement, external roster (every import of it is a row), cross-host rows or
 * profile, or a mounted entry is gone; under an agent preview, a route-level view of it only when
 * the update's re-runs left it mounted); the host mounts it fresh instead.
 * KST_PROGRAM_CLIENT_UPDATE_FAILED: the target was applied, failed, and every changed declaration
 * reverted; the instance keeps running `programRevisionId`. Its
 * `removed-component-live` / `replaced-component-live` reasons: a component
 * the target removes, or a component value a re-evaluated declaration
 * replaces, still renders after the affected instances re-ran.
 */
export type ClientInterpreterUpdateDiagnostic =
  | {
      readonly code: "KST_INTERPRETED_CLIENT_UPDATE_REFUSED";
      readonly fault: "system";
      readonly reason: ClientInterpreterUpdateRefusalReason;
      readonly repair: {
        readonly id: "report-system-fault";
        readonly params: {
          readonly reason: ClientInterpreterUpdateRefusalReason;
          readonly detail: string;
        };
      };
    }
  | {
      readonly code: "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE";
      readonly fault: "system";
      readonly reason: ClientInterpreterUpdateUnsupportedReason;
      readonly repair: {
        readonly id: "readmit-program";
        readonly params: {
          readonly reason: ClientInterpreterUpdateUnsupportedReason;
          readonly detail: string;
        };
      };
    }
  | {
      readonly code: "KST_PROGRAM_CLIENT_UPDATE_FAILED";
      readonly fault: "user";
      readonly reason: ClientInterpreterUpdateFailureReason;
      readonly repair: {
        readonly id: "resubmit-program";
        readonly params: {
          readonly reason: ClientInterpreterUpdateFailureReason;
          readonly activationId: string;
          readonly programRevisionId: string;
          readonly targetRevisionId: string;
          readonly declaration: string | null;
          readonly causeCode: string | null;
        };
      };
    };

export function clientInterpreterUpdateRefusal(
  reason: ClientInterpreterUpdateRefusalReason,
  detail: string,
): ClientInterpreterUpdateDiagnostic {
  return Object.freeze({
    code: "KST_INTERPRETED_CLIENT_UPDATE_REFUSED" as const,
    fault: "system" as const,
    reason,
    repair: Object.freeze({
      id: "report-system-fault" as const,
      params: Object.freeze({ reason, detail }),
    }),
  });
}

export function clientInterpreterUpdateUnsupported(
  reason: ClientInterpreterUpdateUnsupportedReason,
  detail: string,
): ClientInterpreterUpdateDiagnostic {
  return Object.freeze({
    code: "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE" as const,
    fault: "system" as const,
    reason,
    repair: Object.freeze({
      id: "readmit-program" as const,
      params: Object.freeze({ reason, detail }),
    }),
  });
}

function updateFailureDiagnostic(
  reason: ClientInterpreterUpdateFailureReason,
  params: {
    readonly activationId: string;
    readonly programRevisionId: string;
    readonly targetRevisionId: string;
    readonly declaration: string | null;
    readonly causeCode: string | null;
  },
): ClientInterpreterUpdateDiagnostic {
  return Object.freeze({
    code: "KST_PROGRAM_CLIENT_UPDATE_FAILED" as const,
    fault: "user" as const,
    reason,
    repair: Object.freeze({
      id: "resubmit-program" as const,
      params: Object.freeze({ reason, ...params }),
    }),
  });
}

export function clientInterpreterRenderDiagnostic(
  reason: ClientInterpreterRenderReason,
  detail: string,
): ClientInterpreterAdapterDiagnostic {
  return Object.freeze({
    code: "KST_PROGRAM_CLIENT_RENDER_REFUSED" as const,
    fault: "system" as const,
    reason,
    repair: Object.freeze({
      id: "report-system-fault" as const,
      params: Object.freeze({ reason, detail }),
    }),
  });
}

function jsxFormDiagnostic(
  reason: ClientInterpreterJsxFormReason,
  tag: string,
): ClientInterpreterAdapterDiagnostic {
  return Object.freeze({
    code: "KST_PROGRAM_CLIENT_JSX_UNSUPPORTED" as const,
    fault: "user" as const,
    reason,
    repair: Object.freeze({
      id: "rewrite-unsupported-program-form" as const,
      params: Object.freeze({ reason, tag }),
    }),
  });
}

function resourceDiagnostic(
  reason: ClientInterpreterResourceReason,
  budget: number,
): ClientInterpreterAdapterDiagnostic {
  return Object.freeze({
    code: "KST_PROGRAM_CLIENT_RESOURCES_EXHAUSTED" as const,
    fault: "user" as const,
    reason,
    repair: Object.freeze({
      id: "reduce-iteration-or-split-node" as const,
      params: Object.freeze({ reason, budget }),
    }),
  });
}

/** Host codes whose aborts carry their own system diagnostic (`{reason, ...}` params). */
const SYSTEM_HOST_CODES: ReadonlySet<string> = new Set([
  "KST_PROGRAM_CLIENT_BINDING_MISSING",
  "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT",
  "KST_PROGRAM_CROSS_HOST_PORT_UNBOUND",
  "KST_PROGRAM_CLIENT_RENDER_REFUSED",
  "KST_PROGRAM_CROSS_HOST_RESOLVER_MISSING",
]);

/**
 * The interpreter error a thrown value stands for: itself, or the origin of an error the relaxed
 * interpreter raised as a realm error (an ordinary throw, not an abort).
 */
function interpErrorOf(cause: unknown): InterpError | undefined {
  return runtimeErrorOrigin(cause) ?? (isInterpError(cause) ? cause : undefined);
}

/**
 * The fault of a stop's cause. An abort carries its own; an interpreter error, or the origin of a
 * relaxed one, has its code's registered fault; an ordinary throw is the interpreted code's.
 */
function causeFault(
  cause: unknown,
  runtime: ProgramClientHostDiagnostic | undefined,
): "user" | "system" {
  const interp = interpErrorOf(cause);
  if (interp !== undefined) return INTERP_CODE_FAULT[interp.code];
  if (isInterpreterHostAbort(cause) || isCallableHandleDiagnostic(cause)) return cause.fault;
  if (runtime !== undefined) return runtime.fault;
  return "user";
}

/** A failure cause's fault: a coded abort's or this runtime's coded fault's own, else the author's. */
export function interpreterCauseFault(
  cause: unknown,
  hostDiagnostic?: ClientInterpreterHostDiagnosticReader,
): "user" | "system" {
  return causeFault(cause, isClientInterpreterAbort(cause) ? undefined : hostDiagnostic?.(cause));
}

/** The system diagnostic a system-fault cause reports in place of KST_PROGRAM_CLIENT_INSTANCE_STOPPED. */
function systemStopDiagnostic(
  cause: unknown,
  runtime: ProgramClientHostDiagnostic | undefined,
): ClientInterpreterStopCauseDiagnostic {
  if (runtime !== undefined && /^KST_[A-Z0-9_]+$/.test(runtime.code)) {
    const reason = runtime.repair.params["reason"];
    return Object.freeze({
      code: runtime.code as `KST_${string}`,
      fault: "system" as const,
      reason: typeof reason === "string" ? reason : runtime.code,
      repair: runtime.repair,
    });
  }
  if (isInterpreterHostAbort(cause) && SYSTEM_HOST_CODES.has(cause.code)) {
    const repair = cause.repair;
    const reason = repair?.params["reason"];
    if (repair !== undefined && typeof reason === "string") {
      // The binding, adapter and program instantiation mint these aborts from their own diagnostics.
      return Object.freeze({
        code: cause.code,
        fault: "system",
        reason,
        repair,
      }) as ClientInterpreterStopCauseDiagnostic;
    }
  }
  const message = cause instanceof Error ? cause.message : String(cause);
  const code = codeOf(cause) ?? "uncoded";
  // An InterpError's message already leads with its code.
  return clientInterpreterRenderDiagnostic(
    "system-abort",
    message.startsWith(`${code}: `) ? message : `${code}: ${message}`,
  );
}

/**
 * The diagnostic of one instance stop. A user-fault cause is KST_PROGRAM_CLIENT_INSTANCE_STOPPED with the
 * instance identity; a system-fault cause reports its own system diagnostic
 * (KST_PROGRAM_CLIENT_BINDING_MISSING-KST_PROGRAM_CLIENT_RENDER_REFUSED and KST_PROGRAM_CROSS_HOST_RESOLVER_MISSING as minted, a coded fault of the installed
 * client runtime as itself, otherwise KST_PROGRAM_CLIENT_RENDER_REFUSED `system-abort`), because a
 * registry code has one fault and one repair. `hostDiagnostic` recognizes the
 * runtime's coded faults; an authored value with a `code` is not one.
 */
export function clientInterpreterStopDiagnostic(
  reason: ClientInterpreterStopReason,
  identity: ClientInterpreterIdentity,
  cause: unknown,
  hostDiagnostic?: ClientInterpreterHostDiagnosticReader,
): ClientInterpreterStopCauseDiagnostic {
  const runtime = isClientInterpreterAbort(cause) ? undefined : hostDiagnostic?.(cause);
  if (causeFault(cause, runtime) === "system") return systemStopDiagnostic(cause, runtime);
  return Object.freeze({
    code: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED" as const,
    fault: "user" as const,
    reason,
    repair: Object.freeze({
      id: "resubmit-program" as const,
      params: Object.freeze({
        reason,
        activationId: identity.activationId,
        programRevisionId: identity.revisionId,
        // Only a coded abort, an interpreter-raised error or a runtime fault names a cause; an
        // authored value's `code` is data.
        causeCode:
          runtimeErrorOrigin(cause)?.code ??
          (isClientInterpreterAbort(cause) ? codeOf(cause) : (runtime?.code ?? null)),
      }),
    }),
  });
}

/** The uncatchable host abort carrying one adapter or binding diagnostic. */
export function clientInterpreterAbort(
  diagnostic: ClientInterpreterStopCauseDiagnostic,
  detail: string,
): InterpreterHostAbort {
  return mintInterpreterHostAbort({
    code: diagnostic.code,
    fault: diagnostic.fault,
    repair: diagnostic.repair,
    detail,
  });
}

function codeOf(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

/**
 * Interpreter and host aborts: coded refusals interpreted code cannot catch.
 * Everything else is an ordinary authored or host throw with its identity.
 */
export function isClientInterpreterAbort(error: unknown): boolean {
  return isInterpError(error) || isInterpreterHostAbort(error) || isCallableHandleDiagnostic(error);
}

/**
 * The thrown value's own text: an own string `message` (an `InterpError`'s without its code
 * prefix), a primitive's string form, else none. It reads an own data property's value, so no
 * accessor or `toString` runs; a thrown Proxy's `getOwnPropertyDescriptor` trap does run, and one
 * that throws leaves no message.
 */
function componentCauseMessage(cause: unknown): string | undefined {
  if ((typeof cause !== "object" || cause === null) && typeof cause !== "function") {
    return String(cause);
  }
  let message: unknown;
  try {
    message = Object.getOwnPropertyDescriptor(cause, "message")?.value;
  } catch {
    return undefined;
  }
  if (typeof message !== "string") return undefined;
  if (isInterpError(cause) && message.startsWith(`${cause.code}: `)) {
    return message.slice(cause.code.length + 2);
  }
  return message;
}

/**
 * A contained render failure retains the interpreted expression's identity when available, and
 * the thrown value's message, coded or not, as `causeMessage`. A failed managed read, or a
 * marked user fault (a server function's answer), names instead its runtime cause
 * (`containedFaultCause`).
 */
export function componentRenderDiagnostic(slot: string, cause: unknown) {
  const interp = interpErrorOf(cause);
  const queryCause = containedFaultCause(cause);
  const text = queryCause === undefined ? componentCauseMessage(cause) : queryCause.causeMessage;
  const message = text === undefined ? undefined : boundedCauseMessage(text);
  return {
    code: "KST_AUTHORED_CODE_FAILED" as const,
    fault: "user" as const,
    repairId: "fix-node-body" as const,
    params: {
      slot,
      ...(queryCause !== undefined
        ? { causeCode: queryCause.causeCode }
        : interp === undefined
          ? {}
          : {
              causeCode: interp.code,
              ...(interp.nodeId === undefined ? {} : { nfId: interp.nodeId }),
            }),
      ...(message === undefined || message.length === 0 ? {} : { causeMessage: message }),
    },
  };
}

export function componentErrorFallback(declaration: string): HTMLElement {
  const fallback = document.createElement("span");
  fallback.setAttribute("data-component-error", declaration);
  fallback.setAttribute("role", "alert");
  fallback.style.cssText = FALLBACK_INLINE_STYLE;
  fallback.textContent = "This section could not render.";
  return fallback;
}

let propagatingComponentErrors = 0;
let componentErrorSink: ((error: unknown) => void) | undefined;

/**
 * Shared by both executors, including interpreted instances created during a native reveal. While
 * `run` runs, a component boundary neither contains an error nor hands it to an authored `Errored`,
 * except a managed read's failure (`isManagedQueryFailure`), which it handles as outside `run`.
 * With `sink`, the boundary records the error there and renders nothing, so the transaction that
 * owns `run` fails and rolls back; a rethrow would reach an authored `Errored`, whose fallback
 * would let the failed transaction commit, or halt reactivity without one. A system fault is
 * recorded the same way; a program abort is not (its instance already stopped and reported it).
 */
export function withComponentErrorPropagation<T>(run: () => T, sink?: (error: unknown) => void): T {
  propagatingComponentErrors++;
  const outer = componentErrorSink;
  if (sink !== undefined) componentErrorSink = sink;
  try {
    return run();
  } finally {
    propagatingComponentErrors--;
    componentErrorSink = outer;
  }
}

export function componentErrorsMustPropagate(): boolean {
  return propagatingComponentErrors > 0;
}

/** Records `error` in the propagating transaction's sink; false when no sink takes it. */
export function sinkPropagatedComponentError(error: unknown): boolean {
  if (propagatingComponentErrors === 0 || componentErrorSink === undefined) return false;
  componentErrorSink(error);
  return true;
}

// ── Solid web runtime, bound from the served library namespace ──────────────

type Setter = (node: Element, name: string, value: unknown) => void;

/** The installed `@solidjs/web` and `solid-js` exports the adapter calls. */
export interface ClientSolidWeb {
  readonly addEvent: (node: Element, name: string, handler: unknown, delegate?: boolean) => void;
  readonly applyRef: (ref: unknown, element: Element) => void;
  readonly claimElement: (node: Element, owner?: object | null) => void;
  readonly className: (node: Element, value: unknown, prev?: unknown) => void;
  readonly createComponent: (component: unknown, props: unknown) => unknown;
  /** `passThrough` is the kernel fork's option (`solid-kernel` boundaries.ts; `component-error-handoff.ts`). */
  readonly createErrorBoundary: (
    fn: () => unknown,
    fallback: (error: () => unknown, reset: () => void) => unknown,
    options?: { readonly passThrough?: (error: unknown) => boolean },
  ) => unknown;
  readonly createRoot: <T>(init: (dispose: () => void) => T) => T;
  readonly createSignal: (...args: unknown[]) => unknown;
  readonly createStore: (...args: unknown[]) => unknown;
  readonly flush: () => void;
  readonly getOwner: () => object | null;
  /** The computation tracking reads now; null outside a tracking scope (a component body). */
  readonly getObserver: () => object | null;
  /** Nonzero while the running effect is a stale reader of an open hold (compiled `_$heldRead`). */
  readonly heldRead: () => number;
  readonly NotReadyError: new (...args: never[]) => unknown;
  readonly delegateEvents: (names: readonly string[]) => void;
  readonly effect: <T>(compute: () => T, apply: (value: T, prev: T | undefined) => void) => void;
  readonly insert: (
    parent: Node,
    accessor: unknown,
    marker?: Node | null,
    initial?: unknown,
  ) => unknown;
  readonly memo: <T>(fn: () => T) => () => T;
  readonly mergeProps: (...sources: unknown[]) => unknown;
  readonly onCleanup: (fn: () => void) => void;
  readonly readShallow: (value: unknown) => unknown;
  readonly ref: (fn: () => unknown, element: Element) => void;
  readonly render: (code: () => unknown, element: Element) => () => void;
  readonly runWithOwner: <T>(owner: unknown, fn: () => T) => T;
  readonly scope: (fn: () => unknown) => unknown;
  readonly setAttribute: Setter;
  readonly setAttributeNS: (node: Element, namespace: string, name: string, value: unknown) => void;
  readonly setProperty: (node: Node, name: string, value: unknown) => void;
  readonly setStyleProperty: (node: Element, name: string, value: unknown) => void;
  readonly spread: (node: Element, props: unknown, skipChildren: boolean) => void;
  readonly style: (node: Element, value: unknown, prev?: unknown) => void;
  /** A `strictReadLabel` names the component in a dev library's pending-async read error, as native `createComponent` does. */
  readonly untrack: <T>(fn: () => T, strictReadLabel?: string | false) => T;
  readonly ChildProperties: ReadonlySet<string>;
  readonly DelegatedEvents: ReadonlySet<string>;
  readonly DOMWithState: Readonly<Record<string, Readonly<Record<string, number>> | undefined>>;
  readonly MathMLElements: ReadonlySet<string>;
  readonly Namespaces: Readonly<Record<string, string | undefined>>;
  readonly SVGElements: ReadonlySet<string>;
  readonly sharedConfig: { readonly hydrating?: unknown };
  /** The kernel's `BOUNDARY` context key in this library (`claimant-boundary.ts`). */
  readonly boundaryKey: symbol;
  /** The library's `For`, when it has one: its proved keyed rows carry runtime row identity. */
  readonly For?: unknown;
  /** Runs `run` with ordinary Solid host lifetime, when the library keeps stable hosts. */
  readonly withoutHostRetention?: <T>(run: () => T) => T;
  /** The kernel's context hook (`context-retarget.ts`). */
  readonly setContextHook: SetContextHook;
}

const WEB_FUNCTIONS = [
  "addEvent",
  "applyRef",
  "claimElement",
  "className",
  "createComponent",
  "createErrorBoundary",
  "createRoot",
  "createSignal",
  "createStore",
  "delegateEvents",
  "effect",
  "flush",
  "getObserver",
  "getOwner",
  "heldRead",
  "insert",
  "memo",
  "mergeProps",
  "NotReadyError",
  "onCleanup",
  "readShallow",
  "ref",
  "render",
  "runWithOwner",
  "scope",
  "setAttribute",
  "setContextHook",
  "setAttributeNS",
  "setProperty",
  "setStyleProperty",
  "spread",
  "style",
  "untrack",
] as const;
const WEB_SETS = ["ChildProperties", "DelegatedEvents", "MathMLElements", "SVGElements"] as const;
const WEB_RECORDS = ["DOMWithState", "Namespaces", "sharedConfig"] as const;

export type ClientSolidWebResult =
  | { readonly ok: true; readonly web: ClientSolidWeb }
  | { readonly ok: false; readonly diagnostic: ClientInterpreterAdapterDiagnostic };

/** Bind the adapter to the served library namespace, by exact export name. */
export function clientSolidWebOf(library: Readonly<Record<string, unknown>>): ClientSolidWebResult {
  const web: Record<string, unknown> = {};
  const missing = (name: string): ClientSolidWebResult => ({
    ok: false,
    diagnostic: clientInterpreterRenderDiagnostic("library-incomplete", name),
  });
  for (const name of WEB_FUNCTIONS) {
    const value = library[name];
    if (typeof value !== "function") return missing(name);
    web[name] = value;
  }
  for (const name of WEB_SETS) {
    const value = library[name];
    if (!(value instanceof Set)) return missing(name);
    web[name] = value;
  }
  for (const name of WEB_RECORDS) {
    const value = library[name];
    if (typeof value !== "object" || value === null) return missing(name);
    web[name] = value;
  }
  // Probed here, where the runtime is bound outside any effect: the probe builds an ownerless root,
  // which rc.15 refuses inside an effect callback.
  web.boundaryKey = boundaryKey(web as unknown as BoundaryRuntime);
  if (typeof library.For === "function") web.For = library.For;
  if (typeof library.withoutHostRetention === "function")
    web.withoutHostRetention = library.withoutHostRetention;
  return { ok: true, web: Object.freeze(web) as unknown as ClientSolidWeb };
}

// ── Donor block ──────────────────────────────────────────────────────────────

function elementFactory(SVGElements: ReadonlySet<string>, MathMLElements: ReadonlySet<string>) {
  // ---------------------------------------------------------------------------
  // Donor block, copied verbatim.
  // Source: solidjs/solid@9a29b1a07aa3e06ee32afd1fc4c18414b4a558bb
  //   packages/html/src/tagged-jsx.ts lines 44-50
  //   (file sha256 8c2a818935e39d1fa4ae4eadb578705ad266845fdf72ab342a7eb9ff52d572e5)
  // License: MIT, Copyright (c) 2016-2025 Ryan Carniato (solidjs/solid root LICENSE).
  // ---------------------------------------------------------------------------
  const createElement = (name: string) => {
    return SVGElements.has(name)
      ? document.createElementNS("http://www.w3.org/2000/svg", name)
      : MathMLElements.has(name)
        ? document.createElementNS("http://www.w3.org/1998/Math/MathML", name)
        : document.createElement(name);
  };
  // --- end donor block -------------------------------------------------------
  return createElement;
}

// ── Static attribute text ────────────────────────────────────────────────────

function isLiteral(value: unknown): value is string | number | boolean | null {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

/**
 * Template text normalization of literal `class`/`style` values (babel-plugin
 * `trimWhitespace`, then `; ` -> `;` and `: ` -> `:` for style).
 */
function templateText(name: string, text: string): string {
  if (name !== "class" && name !== "style") return text;
  let out = text.replace(/\r/g, "");
  if (out.includes("\n")) {
    out = out
      .split("\n")
      .map((line, index) => (index ? line.replace(/^\s*/g, "") : line))
      .filter((line) => !/^\s*$/.test(line))
      .join(" ");
  }
  out = out.replace(/\s+/g, " ");
  return name === "style" ? out.replace(/; /g, ";").replace(/: /g, ":") : out;
}

/** One attribute written into the template skeleton; `text` null writes nothing. */
interface Baked {
  readonly name: string;
  readonly text: string | null;
}

function bakedLiteral(name: string, value: string | number | boolean | null): Baked {
  if (value === null || value === false) return { name, text: null };
  return { name, text: value === true ? "" : templateText(name, String(value)) };
}

// ── Template specs ───────────────────────────────────────────────────────────

/** A dynamic attribute of one template element (`onText`: the element's text node). */
interface DynamicAttrSpec {
  readonly onText: boolean;
  readonly name: string;
  readonly property: "style" | "class" | undefined;
  readonly read: () => unknown;
}

type ChildSlot =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "element"; readonly spec: ElementSpec }
  | { readonly kind: "hole"; readonly value: RelaxedJsxValue; readonly marked: boolean };

/**
 * One evaluated intrinsic element: its static skeleton (tag, baked attributes,
 * text, markers and nested elements, identified by `key`) and the bindings its
 * clone receives. A non-root element is returned to the evaluator as its spec
 * and placed by its parent, as the compiler puts it in the parent's template.
 */
class ElementSpec {
  constructor(
    readonly tag: string,
    readonly baked: readonly Baked[],
    readonly attrOps: readonly AttrOp[],
    readonly dynamics: readonly DynamicAttrSpec[],
    /** A claim target whose claim runs in the template's binding effect, after its writes. */
    readonly claimInEffect: boolean,
    readonly textContent: boolean,
    readonly slots: readonly ChildSlot[],
    readonly key: string,
    /** The element's source occurrence (null: unlocated); never part of `key`. */
    readonly occurrence: RelaxedSourceOccurrence | null | undefined,
    /** Whether the element has a spread. */
    readonly spread: boolean,
    /** Attachment hooks only: the scope its JSX evaluated in. */
    readonly scope: RelaxedElementScope | undefined,
  ) {}
}

/** One creation op of a template element; `record` is its attachment element record, if any. */
type AttrOp = (el: Element, record?: InterpretedAttachmentElementV1) => void;

function skeletonKey(
  tag: string,
  baked: readonly Baked[],
  textContent: boolean,
  slots: readonly ChildSlot[],
): string {
  let key = `<${tag}`;
  for (const attr of baked)
    key += attr.text === null ? "" : ` ${attr.name}=${JSON.stringify(attr.text)}`;
  if (textContent) key += " #text";
  key += ">";
  for (const slot of slots) {
    key +=
      slot.kind === "text"
        ? JSON.stringify(slot.text)
        : slot.kind === "element"
          ? slot.spec.key
          : slot.marked
            ? "$"
            : "@";
  }
  return `${key}</>`;
}

interface DynamicAttr {
  readonly node: Element | Text;
  readonly tag: string;
  readonly name: string;
  readonly property: "style" | "class" | undefined;
  readonly read: () => unknown;
}

interface TemplatePlan {
  readonly ops: (() => void)[];
  readonly dynamics: DynamicAttr[];
  /** Claim targets claimed at the end of the binding effect's apply, in template order. */
  readonly claims: Element[];
  /** Attachment element records the clone's elements received, announced after `ops` ran. */
  records: InterpretedAttachmentElementV1[] | undefined;
}

// ── Entry counts ─────────────────────────────────────────────────────────────

export interface EntryCounts {
  /** Component render entries (`invoke`). */
  component: number;
  /** Evaluator-minted reads: insert thunks, effect computes, prop getters, conditions. */
  read: number;
  /** Host calls of exposed interpreted closures: events, row callbacks, retained callbacks. */
  callback: number;
}

export interface TemplateCounts {
  /** Distinct skeletons built. */
  built: number;
  /** Clones handed out (every root element render). */
  cloned: number;
}

// ── The JSX host ─────────────────────────────────────────────────────────────

interface JsxHostContext {
  readonly web: ClientSolidWeb;
  /** Stop the instance before an abort is thrown, so an abort thrown outside any entry still stops it. */
  readonly stop: (abort: InterpreterHostAbort) => void;
  readonly pending: Set<ElementSpec>;
  readonly delegated: ReadonlySet<string>;
  readonly templates: Map<string, Element>;
  readonly counts: TemplateCounts;
  /** Render one component position (`props`: its merged props); see `createClientInterpreterJsxHost`. */
  readonly isolate: (
    component: unknown,
    props: unknown,
    render: () => unknown,
    occurrence: RelaxedSourceOccurrence | null | undefined,
  ) => unknown;
  /** Runtime tracking: one cloned intrinsic element (template root or child) and its occurrence. */
  readonly observe:
    | ((node: Element, occurrence: RelaxedSourceOccurrence | null) => void)
    | undefined;
  /** Attachment hooks only (`interpreted-attachment-registry.ts`). */
  readonly attachment: JsxAttachmentContext | undefined;
}

/** What the JSX host needs to record attachment elements. */
export interface JsxAttachmentContext {
  /** Handed to the evaluator as `RelaxedJsxHost.attachment`. */
  readonly hooks: RelaxedAttachmentHooks;
  readonly registry: InterpretedAttachmentRegistryV1;
  /** The accessor over a captured element scope (`RelaxedInterpreterInstance.attachmentScope`). */
  readonly accessor: (scope: RelaxedElementScope) => object;
}

function createJsxHost(context: JsxHostContext): RelaxedJsxHost {
  const { web, pending, delegated, templates, counts, stop, isolate, observe, attachment } =
    context;
  const createElement = elementFactory(web.SVGElements, web.MathMLElements);

  /** Every JSX-host refusal: stop the instance, then throw. */
  const refuse = (
    diagnostic: ClientInterpreterAdapterDiagnostic,
    detail: string,
  ): InterpreterHostAbort => {
    const abort = clientInterpreterAbort(diagnostic, detail);
    stop(abort);
    return abort;
  };

  const isLocked = (tag: string, name: string): boolean =>
    web.DOMWithState[tag.toUpperCase()]?.[name] !== undefined;
  const isStateful = (tag: string, name: string): boolean =>
    web.DOMWithState[tag.toUpperCase()]?.[name.replace("prop:", "")] === 1;
  const namespaceOf = (name: string): string | undefined =>
    name.includes(":") ? web.Namespaces[name.split(":")[0]!] : undefined;

  /** Attribute setters, following babel-plugin `dom/element.ts` `setAttr` with `hydratable: true`. */
  const setAttr = (
    node: Element | Text,
    tag: string,
    rawName: string,
    value: unknown,
    dynamic: boolean,
    prev?: unknown,
  ): void => {
    let name = rawName;
    let namespace: string | undefined;
    const parts = rawName.split(":");
    if (parts[1] !== undefined && parts[0] === "prop") {
      name = parts[1];
      namespace = "prop";
    }
    const el = node as Element & Record<string, unknown>;
    if (name === "style") {
      web.style(el, value, prev);
      return;
    }
    if (name === "class") {
      web.className(el, value, prev);
      return;
    }
    if (dynamic && name === "textContent") {
      web.setProperty(node, "data", value);
      return;
    }
    const locked = isLocked(tag, name);
    if (web.ChildProperties.has(name) || namespace === "prop" || locked) {
      if (locked || namespace !== "prop") {
        web.setProperty(el, name, value);
        return;
      }
      if (name === "value" && tag === "select") {
        queueMicrotask(() => {
          el[name] = value;
        });
        el[name] = value;
        return;
      }
      if (
        (name === "value" || name === "defaultValue") &&
        (tag === "input" || tag === "textarea")
      ) {
        el[name] = value ?? "";
        return;
      }
      el[name] = value;
      return;
    }
    const ns = namespaceOf(rawName);
    if (ns !== undefined) {
      web.setAttributeNS(el, ns, rawName, value);
      return;
    }
    web.setAttribute(el, rawName, value);
  };

  const writeSplitProperty = (
    node: Element | Text,
    property: "style" | "class",
    key: string,
    value: unknown,
  ): void => {
    const el = node as Element;
    if (property === "style") web.setStyleProperty(el, key, value);
    else el.classList.toggle(key, value as boolean);
  };

  /**
   * A literal static value that compiled output bakes into the template.
   * Stateful DOM names (DOMWithState) are handled by the caller. Undefined:
   * not bakeable, written one-shot. Objects never bake: the evaluator inlines
   * a `style={{…}}` literal's confident members as `style` text itself.
   */
  const bakedStatic = (tag: string, name: string, value: unknown): Baked | undefined => {
    if (name.startsWith("prop:")) return undefined;
    if (!isLiteral(value) || value === null) return undefined;
    if (web.ChildProperties.has(name) || isLocked(tag, name)) return undefined;
    return bakedLiteral(name, value);
  };

  // ── value helpers ──

  /** Compiled `transformCondition` inline form (component props/children, nested branches). */
  const inlineCondition = (condition: Condition): unknown =>
    web.memo(() => !!condition.test())() ? branch(condition.whenTrue) : branch(condition.whenFalse);

  /** A selected branch: a read, or a nested condition whose memo is created as it runs. */
  const branch = (selected: ConditionBranch): unknown =>
    typeof selected === "function" ? selected() : inlineCondition(selected);

  /** Compiled element-child condition: memo built at bind time, branches lazy. */
  const conditionAccessor = (condition: Condition): (() => unknown) => {
    const test = web.memo(() => !!condition.test());
    return () => (test() ? branch(condition.whenTrue) : branch(condition.whenFalse));
  };

  const readValue = (value: RelaxedJsxValue): unknown =>
    value.kind === "static" ? value.value : value.read();

  const defineValue = (target: object, key: string, value: RelaxedJsxValue): void => {
    if (value.kind === "static") {
      Object.defineProperty(target, key, {
        value: value.value,
        enumerable: true,
        configurable: true,
        writable: true,
      });
      return;
    }
    const { condition, read } = value;
    Object.defineProperty(target, key, {
      get: condition !== undefined ? () => inlineCondition(condition) : () => read(),
      enumerable: true,
      configurable: true,
    });
  };

  const isRefValue = (value: unknown): value is AnyFn | AnyFn[] =>
    typeof value === "function" || Array.isArray(value);

  const childAccessor = (child: RelaxedJsxValue): unknown => {
    if (child.kind === "static")
      return child.scoped ? web.scope(child.value as () => unknown) : child.value;
    const { condition, read } = child;
    const accessor = condition !== undefined ? conditionAccessor(condition) : () => read();
    return child.scoped ? web.scope(accessor) : accessor;
  };

  /** A child in a multi-child component getter or a fragment array. */
  const multiChild = (child: RelaxedJsxValue): unknown => {
    if (child.kind === "static") return child.value;
    if (child.jsx === true) return child.read();
    const { condition, read } = child;
    return web.memo(condition !== undefined ? () => inlineCondition(condition) : () => read());
  };

  // ── element ops ──

  // Only `isEventName` names reach here (rc.14 `4f676973`): `onclick` and `on:click` are
  // attributes, as in compiled output.
  // With an attachment element record, every function handler (a tuple's `fn`) is installed as
  // the record's dispatcher; a tuple's `data` stays where Solid keeps it.
  const eventOp = (name: string, value: RelaxedJsxValue): AttrOp => {
    const ev = name.slice(2).toLowerCase();
    return (el, record) => {
      const node = el as Element & Record<string, unknown>;
      const read = readValue(value);
      const handler =
        record === undefined
          ? read
          : Array.isArray(read)
            ? [record.dispatcher(ev, read[0]), ...read.slice(1)]
            : record.dispatcher(ev, read);
      if (web.DelegatedEvents.has(ev)) {
        if (!delegated.has(ev)) {
          throw refuse(
            clientInterpreterRenderDiagnostic(
              "adapter-invariant",
              `delegated event ${ev} was not registered at instantiation`,
            ),
            `delegated event ${ev} was not registered at instantiation`,
          );
        }
        if (Array.isArray(handler)) {
          if (handler.length > 1) node[`_$$${ev}Data`] = handler[1];
          node[`_$$${ev}`] = handler[0];
        } else if (typeof handler === "function") {
          node[`_$$${ev}`] = handler;
        } else {
          web.addEvent(el, ev, handler, true);
        }
        return;
      }
      if (Array.isArray(handler)) {
        const [fn, data] = handler as [AnyFn, unknown];
        el.addEventListener(ev, handler.length > 1 ? (e) => fn(data, e) : (fn as EventListener));
      } else if (typeof handler === "function") {
        el.addEventListener(ev, handler as EventListener);
      } else {
        web.addEvent(el, ev, handler, false);
      }
    };
  };

  const refOp =
    (tag: string, prop: Extract<RelaxedJsxProp, { kind: "ref" }>): AttrOp =>
    (el) => {
      const value = readValue(prop.value);
      if (isRefValue(value)) {
        web.ref(() => value, el);
      } else if (prop.assign !== undefined) {
        prop.assign(el);
      } else {
        throw refuse(
          jsxFormDiagnostic("ref-not-assignable", tag),
          `<${tag} ref> is neither a function, an array nor an assignable binding`,
        );
      }
    };

  /** Element spread: every non-ref attribute becomes a `spread` source, as compiled. */
  const spreadOp = (props: readonly RelaxedJsxProp[], skipChildren: boolean): AttrOp => {
    const sources: unknown[] = [];
    let running: Record<string, unknown> | undefined;
    for (const prop of props) {
      if (prop.kind === "ref") continue;
      if (prop.kind === "spread") {
        if (running !== undefined) sources.push(running);
        running = undefined;
        const value = prop.value;
        sources.push(value.kind === "static" ? value.value : () => value.read());
        continue;
      }
      running ??= {};
      defineValue(running, prop.name, prop.value);
    }
    if (running !== undefined) sources.push(running);
    const onlySpread = sources.length === 1 && props.every((p) => p.kind !== "attr");
    return (el) => {
      web.spread(el, onlySpread ? sources[0] : sources, skipChildren);
    };
  };

  /**
   * Constant-folded text: the compiler bakes literal string/number children
   * into the template. A non-literal value or a JSX result (a component
   * returning a string) is inserted between markers instead.
   */
  const isTemplateText = (child: RelaxedJsxValue): boolean =>
    child.kind === "static" &&
    child.literal &&
    child.jsx !== true &&
    !child.scoped &&
    (typeof child.value === "string" || typeof child.value === "number");

  const pendingSpecOf = (child: RelaxedJsxValue): ElementSpec | undefined =>
    child.kind === "static" && child.value instanceof ElementSpec && pending.has(child.value)
      ? child.value
      : undefined;

  const elementSpec = (
    tag: string,
    props: readonly RelaxedJsxProp[],
    children: readonly RelaxedJsxValue[],
    occurrence: RelaxedSourceOccurrence | null | undefined,
    scope: RelaxedElementScope | undefined,
  ): ElementSpec => {
    const baked: Baked[] = [];
    const attrOps: AttrOp[] = [];
    const dynamics: DynamicAttrSpec[] = [];
    let textContent = false;
    const hasSpread = props.some((prop) => prop.kind === "spread");
    const attrNames = new Set(props.flatMap((prop) => (prop.kind === "attr" ? [prop.name] : [])));
    let kids = children;

    for (const prop of props) {
      if (prop.kind === "ref") {
        attrOps.unshift(refOp(tag, prop));
        continue;
      }
      if (hasSpread) continue;
      if (prop.kind !== "attr") continue;
      const { name, value, property } = prop;
      // An evaluator split of one `style={{…}}` / `class={{…}}` member (babel
      // `_styleProperty` / `_classProperty`): `name` is the key, written with
      // `setStyleProperty` / `classList.toggle`, one-shot or in the batched effect.
      if (property !== undefined) {
        if (value.kind === "static") {
          const once = property === "class" ? !!value.value : value.value;
          attrOps.push((el) => writeSplitProperty(el, property, name, once));
        } else {
          dynamics.push({ onText: false, name, property, read: value.read });
        }
        continue;
      }
      // Guard: program qualification refuses `children-attribute` and
      // `text-content-with-children` (KST_EXECUTION_PROFILE_UNSUPPORTED) before activation.
      if (name === "children") {
        throw refuse(
          jsxFormDiagnostic("children-attribute", tag),
          `<${tag} children={...}> is not supported`,
        );
      }
      if (isEventName(name)) {
        attrOps.unshift(eventOp(name, value));
        continue;
      }
      if (value.kind === "static") {
        if (
          web.DOMWithState[tag.toUpperCase()]?.[name] !== undefined &&
          value.literal &&
          isLiteral(value.value)
        ) {
          // `transformSpecialCaseAttributes`: literal stateful values inline into
          // the template (a textarea value becomes its text); a non-default one
          // shadowed by its `default*` sibling becomes a one-shot `prop:` write.
          const isDefault =
            name.includes("default") ||
            !attrNames.has(`default${name[0]!.toUpperCase()}${name.slice(1)}`);
          const attrName = name.replace("default", "").toLowerCase();
          if (isDefault && tag === "textarea" && attrName === "value" && value.value !== null) {
            kids = [{ kind: "static", value: String(value.value), scoped: false, literal: true }];
          } else if (isDefault) {
            baked.push(bakedLiteral(attrName, value.value));
          } else {
            const literal = value.value;
            attrOps.push((el) => setAttr(el, tag, `prop:${name}`, literal, false));
          }
          continue;
        }
        // Only literals bake; any other static value is written one-shot as
        // compiled output does (`value={v}` -> `setProperty`, a folded
        // `style={S}` object -> `style(el, S)`).
        const bake = value.literal ? bakedStatic(tag, name, value.value) : undefined;
        if (bake !== undefined) {
          baked.push(bake);
        } else {
          const once = value.value;
          attrOps.push((el) => setAttr(el, tag, name, once, false));
        }
        continue;
      }
      if (name === "textContent") {
        if (kids.length > 0) {
          throw refuse(
            jsxFormDiagnostic("text-content-with-children", tag),
            `<${tag} textContent> with children is not supported`,
          );
        }
        textContent = true;
        dynamics.push({ onText: true, name, property: undefined, read: value.read });
        continue;
      }
      dynamics.push({ onText: false, name, property: undefined, read: value.read });
    }
    if (hasSpread) attrOps.push(spreadOp(props, kids.length > 0));

    // Claim contract (rc.15 `617d1951`): `a[href]` / `form[action]` are claimed after their
    // initial attributes, as compiled output does. Without dynamic bindings the claim is the
    // element's last creation op (after refs, events and one-shot writes, before child inserts);
    // with them it is the binding effect's last write, under the owner current at creation. A
    // spread element gets none here: `spread` claims after its first application.
    const claimAttr = tag === "a" ? "href" : tag === "form" ? "action" : undefined;
    const claimed = !hasSpread && claimAttr !== undefined && attrNames.has(claimAttr);
    if (claimed && dynamics.length === 0)
      attrOps.push((el) => {
        web.claimElement(el);
      });

    const holes = kids.filter(
      (child) => pendingSpecOf(child) === undefined && !isTemplateText(child),
    );
    const single = kids.length === 1 && holes.length === 1;
    const slots: ChildSlot[] = [];
    for (const child of kids) {
      const nested = pendingSpecOf(child);
      if (nested !== undefined) {
        pending.delete(nested);
        slots.push({ kind: "element", spec: nested });
        continue;
      }
      if (isTemplateText(child)) {
        const text = String((child as { readonly value: unknown }).value);
        const last = slots[slots.length - 1];
        if (last?.kind === "text")
          slots[slots.length - 1] = { kind: "text", text: last.text + text };
        else slots.push({ kind: "text", text });
        continue;
      }
      slots.push({ kind: "hole", value: child, marked: !single });
    }
    return new ElementSpec(
      tag,
      baked,
      attrOps,
      dynamics,
      claimed && dynamics.length > 0,
      textContent,
      slots,
      skeletonKey(tag, baked, textContent, slots),
      occurrence,
      hasSpread,
      scope,
    );
  };

  const buildSkeleton = (spec: ElementSpec): Element => {
    const el = createElement(spec.tag);
    for (const attr of spec.baked) {
      if (attr.text === null) continue;
      const ns = namespaceOf(attr.name);
      if (ns !== undefined) el.setAttributeNS(ns, attr.name, attr.text);
      else el.setAttribute(attr.name, attr.text);
    }
    if (spec.textContent) el.appendChild(document.createTextNode(" "));
    for (const slot of spec.slots) {
      if (slot.kind === "text") el.appendChild(document.createTextNode(slot.text));
      else if (slot.kind === "element") el.appendChild(buildSkeleton(slot.spec));
      else if (slot.marked) {
        el.appendChild(document.createComment("$"));
        el.appendChild(document.createComment("/"));
      }
    }
    return el;
  };

  /**
   * A parent element's skeleton facts (`InterpretedAttachmentSkeletonV1`), shared by every spec
   * of one skeleton shape: its key fixes tag and slots, and the spread flag completes it.
   */
  const parentFacts = new Map<string, InterpretedSkeletonParentV1>();
  const parentFactsOf = (spec: ElementSpec): InterpretedSkeletonParentV1 => {
    const key = spec.spread ? `${spec.key}\0spread` : spec.key;
    let facts = parentFacts.get(key);
    if (facts === undefined) {
      facts = Object.freeze({
        tag: spec.tag,
        slots: Object.freeze(
          spec.slots.map((slot) =>
            slot.kind !== "hole" ? slot.kind : slot.marked ? "hole" : "sole-hole",
          ),
        ),
        spread: spec.spread,
      });
      parentFacts.set(key, facts);
    }
    return facts;
  };

  /**
   * The attachment element record of one clone: in its lexical host (the captured scope's), for an
   * element whose occurrence names a roster row. Collected on `plan`, announced after its ops ran.
   */
  const elementRecord = (
    spec: ElementSpec,
    el: Element,
    plan: TemplatePlan,
    owner: object,
    parent: ElementSpec | null,
    index: number,
  ): InterpretedAttachmentElementV1 | undefined => {
    const scope = spec.scope;
    const host = scope?.host as InterpretedAttachmentHostV1 | null | undefined;
    if (scope === undefined || host == null) return undefined;
    const row = spec.occurrence == null ? null : occurrenceRowOf(spec.occurrence);
    if (row === null) return undefined;
    const record = attachment!.registry.element(
      host,
      row.row.ref,
      el,
      owner,
      parent === null ? null : parentFactsOf(parent),
      index,
      scope,
      attachment!.accessor,
    );
    (plan.records ??= []).push(record);
    return record;
  };

  /**
   * Collect the clone's bindings in compiled order. `owner`: attachment hooks only, the owner
   * releasing the clone's records; `parent` and `index` place `spec` in its parent's skeleton.
   */
  const bindSpec = (
    spec: ElementSpec,
    el: Element,
    plan: TemplatePlan,
    owner?: object,
    parent: ElementSpec | null = null,
    index = 0,
  ): void => {
    // The clone, not the shape-shared skeleton: each clone of each occurrence registers itself.
    if (spec.occurrence !== undefined) observe?.(el, spec.occurrence);
    const record =
      owner === undefined ? undefined : elementRecord(spec, el, plan, owner, parent, index);
    for (const op of spec.attrOps)
      plan.ops.push(record === undefined ? () => op(el) : () => op(el, record));
    for (const dynamic of spec.dynamics) {
      plan.dynamics.push({
        node: dynamic.onText ? (el.firstChild as Text) : el,
        tag: spec.tag,
        name: dynamic.name,
        property: dynamic.property,
        read: dynamic.read,
      });
    }
    if (spec.claimInEffect) plan.claims.push(el);
    let node = el.firstChild;
    for (let at = 0; at < spec.slots.length; at += 1) {
      const slot = spec.slots[at]!;
      if (slot.kind === "text") {
        node = node!.nextSibling;
      } else if (slot.kind === "element") {
        bindSpec(slot.spec, node as Element, plan, owner, spec, at);
        node = node!.nextSibling;
      } else if (slot.marked) {
        const marker = node!.nextSibling!;
        const child = slot.value;
        plan.ops.push(() => {
          web.insert(el, childAccessor(child), marker, []);
        });
        node = marker.nextSibling;
      } else {
        const child = slot.value;
        plan.ops.push(() => {
          web.insert(el, childAccessor(child));
        });
      }
    }
  };

  /** `claims`: claim targets claimed after every write of each apply, under `owner` (compiled `_o$`). */
  const bindDynamics = (
    dynamics: readonly DynamicAttr[],
    claims: readonly Element[],
    owner: object | null,
  ): void => {
    if (dynamics.length === 0) return;
    const shallow = (d: DynamicAttr) =>
      d.property === undefined && (d.name === "class" || d.name === "style");
    const compute = (d: DynamicAttr): unknown =>
      d.property === "class" ? !!d.read() : shallow(d) ? web.readShallow(d.read()) : d.read();
    const claim = (): void => {
      for (const el of claims) web.claimElement(el, owner);
    };
    if (dynamics.length === 1) {
      const d = dynamics[0]!;
      web.effect(
        () => compute(d),
        (value: unknown, prev: unknown) => {
          if (d.property !== undefined) writeSplitProperty(d.node, d.property, d.name, value);
          else setAttr(d.node, d.tag, d.name, value, true, shallow(d) ? prev : undefined);
          claim();
        },
      );
      return;
    }
    // Compiled grouped effects (#4872): with a stateful prop (`value`, `checked`, ...) the compute
    // reads `heldRead()` after every value, and the apply skips an unchanged stateful write while
    // it is set, so a sibling's re-run does not put a held write's committed value back.
    const stateful = dynamics.some((d) => d.property === undefined && isStateful(d.tag, d.name));
    const held = dynamics.length;
    web.effect(
      () => {
        const values = dynamics.map(compute);
        if (stateful) values.push(web.heldRead());
        return values;
      },
      (values: unknown[], prev: unknown[] | undefined) => {
        dynamics.forEach((d, index) => {
          const value = values[index];
          if (d.property !== undefined) {
            if (value !== prev?.[index]) writeSplitProperty(d.node, d.property, d.name, value);
          } else if (isStateful(d.tag, d.name)) {
            if (value !== prev?.[index] || !values[held])
              setAttr(d.node, d.tag, d.name, value, true, prev?.[index]);
          } else if (shallow(d)) {
            setAttr(d.node, d.tag, d.name, value, true, prev?.[index]);
          } else if (d.name === "textContent") {
            if (prev === undefined || value !== prev[index])
              setAttr(d.node, d.tag, d.name, value, true);
          } else if (value !== prev?.[index]) {
            setAttr(d.node, d.tag, d.name, value, true);
          }
        });
        claim();
      },
    );
  };

  const element: RelaxedJsxHost["element"] = (tag, props, children, root, occurrence, scope) => {
    if (scope !== undefined) attachment?.registry.captured();
    const spec = elementSpec(tag, props, children, occurrence, scope);
    if (!root) {
      pending.add(spec);
      return spec;
    }
    let skeleton = templates.get(spec.key);
    if (skeleton === undefined) {
      skeleton = buildSkeleton(spec);
      templates.set(spec.key, skeleton);
      counts.built += 1;
    }
    counts.cloned += 1;
    const el = skeleton.cloneNode(true) as Element;
    const plan: TemplatePlan = { ops: [], dynamics: [], claims: [], records: undefined };
    // Attachment hooks: the clone's elements are recorded in their lexical hosts and released with
    // the owner current now; without an owner nothing is recorded.
    const recordOwner =
      attachment === undefined || scope === undefined ? null : (web.getOwner() as object | null);
    if (recordOwner !== null) {
      bindSpec(spec, el, plan, recordOwner);
      const records = plan.records;
      if (records !== undefined)
        web.onCleanup(() => {
          attachment!.registry.release(records);
        });
    } else bindSpec(spec, el, plan);
    const owner = plan.claims.length > 0 ? web.getOwner() : null;
    for (const op of plan.ops) op();
    bindDynamics(plan.dynamics, plan.claims, owner);
    if (plan.records !== undefined) attachment!.registry.announce(plan.records);
    return el;
  };

  const component: RelaxedJsxHost["component"] = (Comp, props, children, occurrence) => {
    if (typeof Comp !== "function") {
      throw refuse(
        jsxFormDiagnostic("component-not-callable", typeof Comp),
        "component value is not a function",
      );
    }
    const sources: unknown[] = [];
    let running: Record<string, unknown> | undefined;
    let dynamicSpread = false;
    for (const prop of props) {
      if (prop.kind === "spread") {
        if (running !== undefined) sources.push(running);
        running = undefined;
        const value = prop.value;
        if (value.kind === "dynamic") {
          dynamicSpread = true;
          sources.push(() => value.read());
        } else {
          sources.push(value.value);
        }
        continue;
      }
      running ??= {};
      if (prop.kind === "ref") {
        const { value, assign } = prop;
        Object.defineProperty(running, "ref", {
          value(element: Element) {
            const r = readValue(value);
            if (isRefValue(r)) web.applyRef(r, element);
            else if (assign !== undefined) assign(element);
            else {
              throw refuse(
                jsxFormDiagnostic("ref-not-assignable", "component"),
                "component ref is neither a function, an array nor an assignable binding",
              );
            }
          },
          enumerable: true,
          configurable: true,
          writable: true,
        });
        continue;
      }
      if (children.length > 0 && prop.name === "children") continue;
      defineValue(running, prop.name, prop.value);
    }
    if (children.length === 1) {
      running ??= {};
      defineValue(running, "children", children[0]!);
    } else if (children.length > 1) {
      running ??= {};
      Object.defineProperty(running, "children", {
        get: () => children.map(multiChild),
        enumerable: true,
        configurable: true,
      });
    }
    if (running !== undefined || sources.length === 0) sources.push(running ?? {});
    const merged = sources.length > 1 || dynamicSpread ? web.mergeProps(...sources) : sources[0];
    return isolate(Comp, merged, () => web.createComponent(Comp, merged), occurrence);
  };

  // A single-child fragment compiles to that child alone (`<>{a()}</>` -> `memo(a)`).
  const fragment: RelaxedJsxHost["fragment"] = (children) =>
    children.length === 1 ? multiChild(children[0]!) : children.map(multiChild);

  return attachment === undefined
    ? { element, component, fragment }
    : { element, component, fragment, attachment: attachment.hooks };
}

/** The adapter's JSX projection alone: the host the evaluator calls, and its template counts. */
export interface ClientInterpreterJsxProjection {
  readonly host: RelaxedJsxHost;
  readonly templates: Readonly<TemplateCounts>;
  /** Non-root elements handed to the evaluator and not yet placed by a parent template. */
  unplaced(): number;
  /** Forget unplaced elements (their entry unwound). */
  clearUnplaced(): void;
}

/**
 * Create the JSX projection over `web`. `delegatedEvents` are the delegated
 * event names registered for this record at load; binding any other
 * delegated event refuses (KST_PROGRAM_CLIENT_RENDER_REFUSED `adapter-invariant`). `stop` hears every
 * refusal before it is thrown. `isolate` renders each component position
 * (default: in place). `observe` hears each cloned element that has an occurrence (runtime
 * tracking). `attachment` records attachment elements (hooks on, application instance only).
 */
export function createClientInterpreterJsxHost(
  web: ClientSolidWeb,
  delegatedEvents: ReadonlySet<string>,
  stop: (abort: InterpreterHostAbort) => void = () => undefined,
  isolate: JsxHostContext["isolate"] = (_component, _props, render) => render(),
  observe?: JsxHostContext["observe"],
  attachment?: JsxAttachmentContext,
): ClientInterpreterJsxProjection {
  const pending = new Set<ElementSpec>();
  const counts: TemplateCounts = { built: 0, cloned: 0 };
  const host = createJsxHost({
    web,
    pending,
    delegated: delegatedEvents,
    templates: new Map(),
    counts,
    stop,
    isolate,
    observe,
    attachment,
  });
  return {
    host,
    templates: counts,
    unplaced: () => pending.size,
    clearUnplaced: () => {
      pending.clear();
    },
  };
}

/** An element event-handler attribute: `on` + uppercase (`onClick`). `onclick` is an attribute. */
function isEventName(name: string): boolean {
  return /^on[A-Z]/u.test(name);
}

/**
 * The delegated event names of the record's intrinsic elements, as the
 * compiler lists them for its module-load `delegateEvents([...])` call.
 * Spread-carried events are delegated by `spread` itself.
 */
function delegatedEventsOf(
  view: NfRecordView,
  delegatable: ReadonlySet<string>,
): readonly string[] {
  const found = new Set<string>();
  const stack: NormNode[] = view.modules.flatMap((module) => [...module.body]);
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (Element.is(node) && !isJsxComponentTag(Element.tag(node))) {
      for (const child of Element.attrs(node)) {
        const name = Attr.is(child) ? Attr.name(child) : undefined;
        if (name === undefined || !isEventName(name)) continue;
        const ev = name.slice(2).toLowerCase();
        if (delegatable.has(ev)) found.add(ev);
      }
    }
    forEachRuntimeChild(node, pushChild, stack);
  }
  return [...found].sort();
}

const pushChild = (child: NormNode, _index: number, stack: NormNode[]): void => {
  stack.push(child);
};

// ── Instance ─────────────────────────────────────────────────────────────────

export interface ClientInterpreterIdentity {
  readonly activationId: string;
  readonly revisionId: string;
}

/** One stop of a running instance: the diagnostic and the value that caused it. */
export interface ClientInterpreterFailure {
  /** KST_PROGRAM_CLIENT_RENDER_REFUSED/KST_PROGRAM_CLIENT_INSTANCE_STOPPED from the instance; the mount adds KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT (`image-superseded`, `rebind-unqualified`, `rebind-failed`). */
  readonly diagnostic: ClientInterpreterStopCauseDiagnostic;
  readonly cause: unknown;
}

export interface ClientInterpreterInstanceInput {
  readonly web: ClientSolidWeb;
  readonly execution: QualifiedSharedNfExecution;
  /**
   * The journal of the Router action registry (`router-action-registry.ts`): an in-place update
   * may re-run, add or remove a module-scope action. Absent, such an update falls back.
   */
  readonly registrations?: InstanceEnvironment["registrations"];
  /** Required by the shared production entry; exact installed native exports. */
  readonly hostRegistry: SharedHostBindingRegistry;
  /**
   * `execution.runtimeTracking` of the image this instance runs; absent is on. Hosts set it from
   * their installed image; the instance's occurrence tracking reads it.
   */
  readonly runtimeTracking?: boolean;
  /**
   * The page's runtime observation (`page-observation.ts`), this instance's source in it and the
   * units of the record it runs, by path, as the record holds them. Observed only with `runtimeTracking` on and a tracking
   * page; otherwise nothing registers with the page. The evaluator always runs with occurrences,
   * because component uses resolve their origins by occurrence.
   */
  readonly observation?: {
    readonly page: PageObservationRuntime;
    readonly source: ObservationSource;
    readonly units: ReadonlyMap<string, DecodedNfUnitV1>;
  };
  readonly sourceOrigins?: InterpreterSourceOriginsV1;
  /** Application module registrations share one graph across actual native slot instances. */
  readonly multipleViews?: true;
  readonly onUsage?: (usage: {
    readonly phase: "initialization" | "component" | "read" | "callback";
    readonly fuel: number;
    readonly allocation: number;
  }) => void;
  /**
   * Dormant attachment registration (`interpreted-attachment-registry.ts`): only the application
   * instance of a record that carries `attachmentHooks` passes it, with the record's units by path
   * (their roster rows name hosts and elements). Program environments and mounts never do; without
   * it the instance does no attachment work.
   */
  readonly attachments?: {
    readonly registry: InterpretedAttachmentRegistryV1;
    readonly units: ReadonlyMap<string, DecodedNfUnitV1>;
  };
  /** The decoded record view the execution qualified; read for its delegated events and entries. */
  readonly view: NfRecordView;
  /** The qualified profile; its resource numbers bound every entry. */
  readonly profile: RelaxedNfExecutionProfile;
  readonly identity: ClientInterpreterIdentity;
  /**
   * The evaluator's host call hook (`RelaxedProfileOptions.invokeHost`), with `componentRun`: the
   * innermost live component run whose Solid owner holds the current one, read on demand; and
   * `componentEntry`, which names the entry (`modulePath#localName`) whose host function a value
   * is: a module-level component of this instance; undefined for any other value.
   */
  readonly invokeHost?: (
    ...input: [
      ...Parameters<
        NonNullable<import("@karst/nf-interpreter/evaluator").RelaxedProfileOptions["invokeHost"]>
      >,
      componentRun: () => ClientComponentRunScope | undefined,
      componentEntry: (value: unknown) => string | undefined,
    ]
  ) => unknown;
  /** Application source projection only; programs supply no application mount stamps. */
  readonly projectComponentProps?: (
    props: unknown,
    site: ReturnType<RelaxedInterpreterInstance["hostCallSite"]>,
  ) => unknown;
  readonly resolveEnvironment: (slot: string) => unknown;
  readonly resolveExternal: (slot: ExternalExportSlot) => unknown;
  /**
   * The dispatch cell of one cross-host row (`ProgramClientBinding.resolveCrossHost`).
   * Required when the record carries cross-host rows; absent, instantiation
   * refuses KST_PROGRAM_CROSS_HOST_RESOLVER_MISSING `resolver-missing`.
   */
  readonly resolveCrossHost?: (localSlot: string) => unknown;
  /**
   * Called synchronously, once, when the instance stops after an abort or an
   * uncaught error (the instance disposes itself at the next microtask), and
   * once after a disposal during which an entry threw (`cleanup-failed`).
   */
  readonly onFailure: (failure: ClientInterpreterFailure) => void;
  /** Host-owned component containment: report a local render failure without stopping the instance. */
  readonly onComponentError?: (declaration: string, cause: unknown) => void;
  /** Called as each component run starts, before its body: a contained failure is not yet current. */
  readonly onComponentRun?: (declaration: string) => void;
  /**
   * Called with each KST_INTERPRETER_EVALUATION_INVALID refusal of a callback or `await` continuation whose run or body an
   * update superseded. Supplying it opts the instance in (every page and program mount, so head
   * following survives an in-flight handler): a refused `await` continuation rejects only its own
   * async call, never as an unhandled rejection, an interpreted call into a closure of a retired
   * component run throws only to its caller, and the instance keeps running. Without it either
   * refusal stops the instance, coded, as any other abort does. Never throws back.
   */
  readonly onRefused?: (refusal: unknown) => void;
  /**
   * Called once per refusal when interpreted code called a closure of a retired component run that
   * it reached through live state (a callback a module kept); `declaration` is the component whose
   * run created it. Never throws back.
   */
  readonly onRetiredCall?: (refusal: unknown, declaration: string) => void;
  /**
   * Every Promise the instance creates or receives (`RelaxedProfileOptions.ownPromise`): the
   * preview overlay's instance (`image/preview-overlay.ts`) marks each handled, so none of its
   * rejections surfaces as unhandled. Read once, at creation.
   */
  readonly ownPromise?: (promise: Promise<unknown>) => void;
  /** Test seam for the negative controls (`@karst/nf-interpreter/shared-test-controls`). */
  readonly instantiate?: (
    execution: QualifiedSharedNfExecution,
    activation: SharedActivation,
  ) => RelaxedInterpreterInstance;
  /** Test seam: host stack budget for nested entries; the interpreter default otherwise. */
  readonly maxEntryDepth?: number;
  /** `ProgramClientImagePort.hostDiagnostic`: a runtime fault reports its own code. */
  readonly hostDiagnostic?: ClientInterpreterHostDiagnosticReader;
}

/**
 * One component run as a host call sees it: values the host keeps for the run, discarded with it,
 * and the run's own Solid owner, so what the host opens there is cleaned up when the run is.
 */
export interface ClientComponentRunScope {
  readonly values: Map<string, unknown>;
  readonly within: <T>(fn: () => T) => T;
}

/** A state primitive the in-place update matches across runs. */
export type ClientInterpreterStatePrimitive = "createSignal" | "createStore";

/** One state primitive a re-run created fresh instead of carrying its predecessor's. */
export interface ClientInterpreterStateReset {
  /** Per-site state retired by an update. */
  readonly code: "KST_CLIENT_STATE_RESET";
  /** Typed repair points to the exact reset site; it carries no authority to restore state. */
  readonly repair: {
    readonly id: "inspect-state-reset";
    readonly params: {
      readonly declaration: string;
      readonly primitive: ClientInterpreterStateReset["primitive"];
      readonly index: number;
    };
  };
  /**
   * The run that created it: a component instance (`modulePath#localName`) or
   * a re-evaluated module declaration (`modulePath#names`, comma-joined).
   */
  readonly declaration: string;
  /**
   * Its position among the run's components or primitives of the same `primitive` (the second
   * `createSignal` the run created); library components count unretained ones first, then retained.
   */
  readonly index: number;
  /** The binding its call initializes, as the interpreter reports it; null for none. */
  readonly binding: string | null;
  /**
   * `installed-component`: an installed application component the run rendered as a tag; a
   * re-run creates it afresh as a native root, so its native state is not carried. `binding` is
   * the program local name.
   * `library-component`: a library component (catalog, Kobalte) the run rendered and the update
   * did not carry: at a site without a proved single occurrence, or with no corresponding site in
   * the target. `binding` is its authored tag.
   */
  readonly primitive: ClientInterpreterStatePrimitive | "installed-component" | "library-component";
  /** Function form (`createSignal(fn)`, `createStore(fn, seed)`): re-derived, never carried. */
  readonly derived: boolean;
}

/** One reset row and its repair. */
function stateReset(
  declaration: string,
  primitive: ClientInterpreterStateReset["primitive"],
  index: number,
  binding: string | null,
  derived: boolean,
): ClientInterpreterStateReset {
  return Object.freeze({
    code: "KST_CLIENT_STATE_RESET" as const,
    declaration,
    index,
    repair: Object.freeze({
      id: "inspect-state-reset" as const,
      params: Object.freeze({ declaration, primitive, index }),
    }),
    binding,
    primitive,
    derived,
  });
}

/** The position of `list[at]` among the entries of `list` with its `primitive`. */
function kindIndex(list: readonly { readonly primitive: string }[], at: number): number {
  let index = 0;
  for (let position = 0; position < at; position++)
    if (list[position]!.primitive === list[at]!.primitive) index++;
  return index;
}

/** The target revision of an in-place update: qualified for the instance's profile and image. */
export interface ClientInterpreterInstanceUpdate {
  readonly execution: QualifiedSharedNfExecution;
  readonly view: NfRecordView;
  readonly revisionId: string;
  /** An unsaved preview must be able to restore the running state exactly on cancel. */
  readonly preview?: true;
  readonly sourceOrigins?: InterpreterSourceOriginsV1;
  readonly stateCorrespondence?: InterpreterStateCorrespondenceV1;
  /**
   * Runtime observation of the target: its units by path as the record holds them (their site rows
   * are indexed) and its source, which replaces the running one when the update commits (an
   * application's release; omitted, the running source stays: a program mount moves its own).
   */
  readonly observation?: {
    readonly units: ReadonlyMap<string, DecodedNfUnitV1>;
    readonly source?: ObservationSource;
  };
  /** The target binding's environment resolver; the running one keeps serving slots the target lacks. */
  readonly resolveEnvironment: (slot: string) => unknown;
  /**
   * The target's cross-host cells, by the target's rows: a row whose server entry is unchanged
   * must resolve to the running cell of that entry. Serves every row once the update commits;
   * a revert restores the running resolver.
   */
  readonly resolveCrossHost?: (localSlot: string) => unknown;
  /**
   * Component declarations whose live instances re-run in place although the target leaves them
   * unchanged, with an update's state matching (an attached entry whose native scope was recreated
   * copies the successor's functions again).
   */
  readonly rerun?: readonly InterpreterDeclarationRef[];
  /**
   * Module-level declarations the target leaves unchanged that re-evaluate anyway, as reset ones
   * do: a re-landed unit's Router query declarations, whose new host binding must receive a value.
   */
  readonly reevaluate?: readonly InterpreterDeclarationRef[];
  /**
   * The entries the target adds are defined before it runs (an agent preview's added slots,
   * `ClientStore.previewSlots`), so a Router the update re-runs can mount the target's page in
   * place of a mounted page whose entry the target drops. Effect: a route-level view of a dropped
   * entry does not refuse `entry-removed` up front; one still mounted after the re-runs reverts the
   * update, which then answers that refusal.
   */
  readonly addedEntriesDefined?: true;
  /**
   * Called as the attempt reverts (it failed, or its prepared update aborts), before a running
   * instance re-runs: the host makes the running revision's own bindings (its read rows, cells)
   * current again, so the restored runs classify their reads by them.
   */
  readonly onRevert?: () => void;
}

/** A scope refresh at the running revision; see {@link ClientInterpreterInstance.beginRefresh}. */
export interface ClientInterpreterRefresh {
  /** Rendered component declarations to re-run in place. */
  readonly rerun: readonly InterpreterDeclarationRef[];
  /** Recreated external imports, as {@link ClientInterpreterInstance.refresh} takes them. */
  readonly externals?: readonly InterpreterDeclarationRef[];
  /**
   * The realm's public environment object was replaced: the instance takes it as its
   * `import.meta.env` row, and the declarations and components that read the row re-evaluate or
   * re-run as for a changed external. An abort restores the row the instance ran with.
   */
  readonly environment?: true;
}

export type ClientInterpreterUpdateResult =
  | {
      readonly ok: true;
      /** The revision the instance now runs. */
      readonly revisionId: string;
      readonly changed: readonly InterpreterDeclarationRef[];
      readonly removed: readonly InterpreterDeclarationRef[];
      /** Unchanged declarations re-evaluated or re-run because they read a changed value binding. */
      readonly affected: readonly InterpreterDeclarationRef[];
      /**
       * State the update did not carry: a primitive a re-run created fresh, and
       * every primitive of a previous component instance no new instance matched.
       */
      readonly resets: readonly ClientInterpreterStateReset[];
    }
  | {
      readonly ok: false;
      /** The revision the instance still runs. */
      readonly revisionId: string;
      readonly diagnostics: readonly ClientInterpreterUpdateDiagnostic[];
      /** The value a failed attempt threw, when there is one. */
      readonly cause?: unknown;
      /**
       * After a reverted attempt: state the revert's re-runs of the running revision's
       * instances did not carry (an installed component restarted under a re-run, a primitive
       * no longer matched). Absent when nothing was attempted.
       */
      readonly resets?: readonly ClientInterpreterStateReset[];
    };

export interface ClientInterpreterUpdateTransaction {
  readonly result: ClientInterpreterUpdateResult;
  commit(): void;
  abort(): void;
}

/** A prepared revision update (`beginUpdate`). */
export interface ClientInterpreterPreparedUpdate extends ClientInterpreterUpdateTransaction {
  /**
   * Abort for an update that begins next in this task: everything `abort` does but the re-runs of
   * the running revision's instances. They stay owed, and the next update or refresh that applies
   * makes them among its own, under its target: each instance runs once, and no code of the
   * running revision runs in between. Call the result once that update was attempted: it makes
   * the owed re-runs then, as `abort` would have, and answers true, when no update took them (it
   * refused before it ran anything, or none began); otherwise it does nothing. A view of an entry
   * only the attempt's target publishes stays mounted with its runs ended: that update renders it
   * afresh in place, and the result unmounts it, as `abort` does. An attempt whose failure reached
   * the host boundary re-runs at once, as `abort` does.
   */
  displace(): () => boolean;
}

export interface ClientInterpreterInstance {
  read(modulePath: string, localName: string): unknown;
  /**
   * Render entry `entryId` as one more view; `mount` is how its placement was mounted (the
   * registry's `SlotPlacement.mount`; default `other`, which observation reads as the entry when no
   * frame is current).
   */
  render(entryId: string, props: object, instanceKey: object, mount?: InstanceMountV1): unknown;
  /**
   * Re-run in place, with their state, the instances that own one of `readers`: owners that read a
   * key their record took when a kept view's records took its new placement's values
   * (`retargetContexts`).
   */
  rereadContexts(readers: readonly object[]): void;
  /**
   * Report the state of view `instanceKey` (`render`), which its placement is about to dispose,
   * as reset: with the update that applies, else with the next one.
   */
  resetView(instanceKey: object): void;
  beginUpdate(target: ClientInterpreterInstanceUpdate): ClientInterpreterPreparedUpdate;
  /**
   * The refusal `update(target)` answers before it runs anything, or undefined when it would
   * attempt the update: KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE when the target cannot run in place (the host mounts it fresh),
   * KST_INTERPRETED_CLIENT_UPDATE_REFUSED when the instance takes no update now. Runs and changes nothing. While a prepared
   * update is open, it answers for the running revision: the verdict once that update aborts.
   */
  updateRefusal(
    target: Pick<ClientInterpreterInstanceUpdate, "execution" | "view" | "addedEntriesDefined">,
  ): ClientInterpreterUpdateDiagnostic | undefined;
  /**
   * Prepare a refresh at the running revision: every live
   * instance of `rerun` re-runs in place, and the declarations reading `externals` re-evaluate, as
   * `refresh` does, with an update's state matching by source origin. The re-runs are visible at
   * once; `commit` retires the runs they replaced, so a callback a predecessor run created refuses
   * KST_INTERPRETER_EVALUATION_INVALID (`superseded-run`); `abort` reverts them. One update or refresh is prepared at a time.
   */
  beginRefresh(refresh: ClientInterpreterRefresh): ClientInterpreterUpdateTransaction;
  /** The running revision now runs for another release: its page observation resolves to `source`. */
  observeSource(source: ObservationSource): void;
  /**
   * Render entry `entryId` under the current Solid owner, in the instance's
   * own root behind its host error boundary. Called once, before any other
   * render of the instance.
   */
  view(entryId: string, props?: object): unknown;
  /**
   * Update the running instance in place to `target`.
   * Synchronous: it flushes the re-runs before returning. A failed attempt
   * reverts in place and does not stop the instance.
   */
  update(target: ClientInterpreterInstanceUpdate): ClientInterpreterUpdateResult;
  /**
   * Refresh recreated external imports in place: the application
   * re-ran the module scope that owns `externals` (by importing module and
   * local name), so each holds a new value. Unchanged `const` declarations and
   * components that read one, directly or through a function declaration,
   * re-evaluate or re-run with an update's state matching, against the running
   * revision; `revisionId` does not change and `lastUpdate` is kept. A
   * failed refresh reverts like an update (KST_PROGRAM_CLIENT_UPDATE_FAILED); the caller decides
   * whether the instance may keep running.
   */
  refresh(externals: readonly InterpreterDeclarationRef[]): ClientInterpreterUpdateResult;
  /** The revision the instance actually runs. */
  readonly revisionId: string;
  /** The last update's result; undefined before the first. */
  readonly lastUpdate: ClientInterpreterUpdateResult | undefined;
  readonly entries: Readonly<EntryCounts>;
  readonly templates: Readonly<TemplateCounts>;
  readonly disposed: boolean;
  /** Dispose the root (cleanups, effects, handlers, DOM), then retire the interpreted instance. */
  dispose(owners?: readonly (() => void)[]): void;
}

export type ClientInterpreterInstanceResult =
  | { readonly ok: true; readonly instance: ClientInterpreterInstance }
  | { readonly ok: false; readonly failure: ClientInterpreterFailure };

/** The call's lexical module-level owner, in its own module (#1033). */
function lexicalOwnerOf(
  site: ReturnType<RelaxedInterpreterInstance["hostCallSite"]>,
): string | null {
  const owner = site.owner;
  return owner !== null && owner.modulePath === site.modulePath ? owner.localName : null;
}

/**
 * `const name = (…) => …` declarations whose arrow `declaration` calls exactly once, directly
 * (`name(…)`), outside the arrow itself, with no other reference to `name` (a JSX tag included). Each run of the
 * declaration calls the arrow at most as often as it reaches that call, so the arrow's body counts
 * as source at the call position. Keyed by the `VarDecl` and the `Call`: both name the binding.
 */
function onceCalledArrows(declaration: NormNode): {
  readonly declarations: ReadonlySet<NormNode>;
  readonly calls: ReadonlyMap<NormNode, NormNode>;
} {
  const references = new Map<string, number>();
  const calls = new Map<string, NormNode[]>();
  const arrows = new Map<string, NormNode[]>();
  const walk = (node: NormNode): void => {
    // A JSX tag names its component as an atom, not an Ident.
    const name = Ident.is(node)
      ? Ident.name(node)
      : Element.is(node)
        ? Element.tag(node)
        : undefined;
    if (name !== undefined) references.set(name, (references.get(name) ?? 0) + 1);
    if (Call.is(node)) {
      const callee = Call.callee(node);
      if (Ident.is(callee))
        calls.set(Ident.name(callee), [...(calls.get(Ident.name(callee)) ?? []), node]);
    }
    if (VarDecl.is(node) && VarDecl.declKind(node) === "const") {
      const target = VarDecl.target(node);
      const init = VarDecl.init(node);
      if (Ident.is(target) && init !== undefined && Arrow.is(init))
        arrows.set(Ident.name(target), [...(arrows.get(Ident.name(target)) ?? []), node]);
    }
    forEachRuntimeChild(node, walk, undefined);
  };
  walk(declaration);
  const declarations = new Set<NormNode>();
  const inlined = new Map<NormNode, NormNode>();
  for (const [name, declared] of arrows) {
    const called = calls.get(name);
    if (declared.length !== 1 || called?.length !== 1 || references.get(name) !== 2) continue;
    const arrow = VarDecl.init(declared[0] as NormNodeOf<"VarDecl">)!;
    let recursive = false;
    const inside = (node: NormNode): void => {
      if (node === called[0]) recursive = true;
      else forEachRuntimeChild(node, inside, undefined);
    };
    inside(arrow);
    if (recursive) continue;
    declarations.add(declared[0]!);
    inlined.set(called[0]!, FunctionLike.body(arrow as NormNodeOf<"Arrow">));
  }
  return { declarations, calls: inlined };
}

/**
 * A source occurrence below a loop or nested callable can create several runtime children.
 * Source correspondence alone cannot select one of them when the parent re-runs. A once-called
 * local arrow is not a nested callable here: its body counts at its one call
 * ({@link onceCalledArrows}). Retain this syntax fact for the decoded module's lifetime; changed
 * modules get a new identity.
 */
const singleComponentSites = new WeakMap<object, ReadonlySet<string>>();
function singletonComponentSites(module: NfRecordView["modules"][number]): ReadonlySet<string> {
  const kept = singleComponentSites.get(module);
  if (kept !== undefined) return kept;
  const sites = new Map<string, boolean>();
  for (const declaration of module.body) {
    const inline = onceCalledArrows(declaration);
    const visit = (node: NormNode, once: boolean, functions: number): void => {
      const nested = functions + (FunctionLike.is(node) || node.kind === "ComponentDecl" ? 1 : 0);
      const unique =
        once &&
        nested <= 1 &&
        node.kind !== "For" &&
        node.kind !== "ForOf" &&
        node.kind !== "While";
      if (Element.is(node)) sites.set(node.id, unique && (sites.get(node.id) ?? true));
      // The inlined arrow is visited at its call, not where it is declared.
      if (inline.declarations.has(node))
        forEachRuntimeChild(
          node,
          (child) => {
            if (child !== VarDecl.init(node as NormNodeOf<"VarDecl">)) visit(child, unique, nested);
          },
          undefined,
        );
      else forEachRuntimeChild(node, (child) => visit(child, unique, nested), undefined);
      const body = inline.calls.get(node);
      if (body !== undefined) visit(body, unique, nested);
    };
    visit(declaration, true, 0);
  }
  const result = new Set([...sites].filter(([, once]) => once).map(([id]) => id));
  singleComponentSites.set(module, result);
  return result;
}

/**
 * A `For` element whose rows can carry runtime row identity, by element id: `select` names its key
 * (`[]` the row value, else a literal projection path) and `accessor` whether the row callback
 * receives an accessor (a `keyed` function) rather than the value.
 */
interface KeyedListSite {
  readonly select: readonly string[];
  readonly accessor: boolean;
}
interface KeyedListSites {
  readonly lists: ReadonlyMap<string, KeyedListSite>;
  /** Row element id to the ids of the lists whose callback creates it directly. */
  readonly rows: ReadonlyMap<string, ReadonlySet<string>>;
}

/**
 * The key a `For` element's `keyed` attribute selects, when source proves it: absent or `true` keys
 * by the row value, and `row => row.a.b` (one plain parameter, non-computed members) by that path,
 * which the adapter reads from data properties without calling authored code. Any other form, a
 * spread that may supply `keyed`, or `children` not passed as exactly one arrow proves nothing.
 */
function keyedListSelector(element: NormNodeOf<"Element">): KeyedListSite | undefined {
  if (
    Element.contentChildCount(element) !== 1 ||
    !Arrow.is(Element.contentChild(element, 0)) ||
    Arrow.async(Element.contentChild(element, 0) as NormNodeOf<"Arrow">)
  )
    return undefined;
  const attrs = Element.attrs(element);
  if (attrs.some((attr) => !Attr.is(attr) || Attr.name(attr) === "children")) return undefined;
  const keyed = attrs.filter(
    (attr) => Attr.name(attr as NormNodeOf<"Attr">) === "keyed",
  ) as NormNodeOf<"Attr">[];
  if (keyed.length === 0) return { select: [], accessor: false };
  if (keyed.length !== 1) return undefined;
  const value = Attr.value(keyed[0]!) as NormNode | undefined;
  if (
    value === undefined ||
    value.kind === "Missing" ||
    (BoolLit.is(value) && BoolLit.value(value) === "true")
  )
    return { select: [], accessor: false };
  if (!Arrow.is(value) || Arrow.async(value)) return undefined;
  const params = ParamList.params(Arrow.params(value));
  const param = params[0] as NormNode | undefined;
  if (
    params.length !== 1 ||
    param === undefined ||
    !Param.is(param) ||
    Param.default(param) !== undefined
  )
    return undefined;
  const path: string[] = [];
  let body = Arrow.body(value) as NormNode;
  while (Member.is(body)) {
    path.unshift(Member.name(body));
    body = Member.object(body) as NormNode;
  }
  return Ident.is(body) && Ident.name(body) === Param.name(param)
    ? { select: path, accessor: true }
    : undefined;
}

/**
 * Keyed row sites: a `For` element at a proved single site whose `keyed` form
 * {@link keyedListSelector} proves, and the elements its row callback creates directly, with no
 * other function or loop between. Rows of one callback share their source occurrence, so source
 * proves only the site; the runtime row key tells the rows apart. An element id that occurs anywhere
 * else is not a row site. Retained for the decoded module's lifetime, as single sites are.
 */
const keyedListCache = new WeakMap<object, KeyedListSites>();
function keyedListSites(module: NfRecordView["modules"][number]): KeyedListSites {
  const kept = keyedListCache.get(module);
  if (kept !== undefined) return kept;
  const single = singletonComponentSites(module);
  const lists = new Map<string, KeyedListSite>();
  const rows = new Map<string, Set<string> | null>();
  const visit = (node: NormNode, list: string | undefined): void => {
    if (Element.is(node)) {
      const prior = rows.get(node.id);
      if (list === undefined) rows.set(node.id, null);
      else if (prior !== null) rows.set(node.id, new Set([...(prior ?? []), list]));
      const site = single.has(node.id) ? keyedListSelector(node) : undefined;
      if (site !== undefined) {
        lists.set(node.id, site);
        const callback = Element.contentChild(node, 0) as NormNodeOf<"Arrow">;
        forEachRuntimeChild(
          node,
          (child) => {
            if (child !== callback) visit(child, undefined);
            else
              forEachRuntimeChild(
                callback,
                (part) => visit(part, part === Arrow.body(callback) ? node.id : undefined),
                undefined,
              );
          },
          undefined,
        );
        return;
      }
    }
    const inner =
      FunctionLike.is(node) ||
      node.kind === "ComponentDecl" ||
      node.kind === "For" ||
      node.kind === "ForOf" ||
      node.kind === "While"
        ? undefined
        : list;
    forEachRuntimeChild(node, (child) => visit(child, inner), undefined);
  };
  for (const declaration of module.body) visit(declaration, undefined);
  const result: KeyedListSites = {
    lists,
    rows: new Map([...rows].filter((entry): entry is [string, Set<string>] => entry[1] !== null)),
  };
  keyedListCache.set(module, result);
  return result;
}

function allocationHook(
  posture: MeteredResourcePosture,
  observe?: (used: number) => void,
): AllocHook {
  let used = 0;
  return (label, units) => {
    used += ALLOC_COST[label] * units;
    observe?.(used);
    if (used > posture.allocation) {
      throw clientInterpreterAbort(
        resourceDiagnostic("allocation-exhausted", posture.allocation),
        `allocation exhausted: program entry charged ${used} units past the ${posture.allocation}-unit budget`,
      );
    }
  };
}

/**
 * Instantiate one qualified client interpreter execution. Module initialization
 * runs here; nothing renders until `view`.
 */
/**
 * The instance each abort or refusal belongs to: the one whose code or boundary minted it. Set on
 * the error path only, once, where the instance mints it or its own entry first catches it (an
 * instance's code runs only inside its own entries, so an abort its interpreter mints meets that
 * instance's boundary before any other's). Another instance that receives it from a call into
 * that code treats it as an ordinary throw and never stops for it.
 */
const ABORT_OWNERS = new WeakMap<object, { readonly activationId: string }>();

/** Each live interpreted instance's retained library instances. */
const liveLibrarySets = new Set<ReadonlySet<LibraryInstance>>();

/** The detached root of every retained library instance, for an error fallback's effect withdraw. */
export function* retainedLibraryRoots(): Generator<object> {
  for (const libraries of liveLibrarySets)
    for (const library of libraries) if (!library.disposed) yield library.root;
}

export function createClientInterpreterInstance(
  input: ClientInterpreterInstanceInput,
): ClientInterpreterInstanceResult {
  const { web, profile } = input;
  /** The running revision; an in-place update replaces it. */
  let identity: ClientInterpreterIdentity = input.identity;
  let sourceOrigins =
    input.sourceOrigins === undefined
      ? undefined
      : retainedInterpreterSourceOriginsV1(input.sourceOrigins);
  let sourcePairs: ReadonlyMap<string, string> | undefined;
  let placementModules = new Map(input.view.modules.map((module) => [module.path, module]));
  /**
   * A call's origin by node id. A component use's element occurrence (the evaluator's occurrence
   * view, always on) selects its use exactly, so identical siblings, one NF node, stay distinct,
   * also in a retained closure that evaluates an earlier revision's module root.
   */
  const originOf = (
    site: ReturnType<RelaxedInterpreterInstance["hostCallSite"]>,
    occurrence?: RelaxedSourceOccurrence | null,
  ): string | null => {
    if (sourceOrigins === undefined || site.callNode === null || site.modulePath === null)
      return null;
    const top = occurrence?.path[0];
    const statement =
      occurrence == null || top === undefined || top >= childCount(occurrence.root)
        ? undefined
        : childAt(occurrence.root, top);
    const use =
      occurrence == null || statement === undefined
        ? null
        : interpreterSourceOriginForOccurrenceV1(
            sourceOrigins,
            occurrence.modulePath,
            occurrence.root,
            occurrence.path,
            statement.id,
          );
    if (use !== null && use.nodeId === site.callNode.id) return use.originId;
    return (
      interpreterSourceOriginForCallV1(
        sourceOrigins,
        site.modulePath,
        site.callNode.id,
        () => lexicalOwnerOf(site),
        site.binding,
      )?.originId ?? null
    );
  };
  const entries: EntryCounts = { component: 0, read: 0, callback: 0 };
  const delegated = new Set(delegatedEventsOf(input.view, web.DelegatedEvents));
  /** Set while an in-place update applies or reverts. */
  let phase: UpdatePhase | undefined;
  /** Set while a held library instance an update left behind is disposed (`disposeLibrary`). */
  let releasingRerun = false;
  let provisionalPhase: UpdatePhase | undefined;
  const observation =
    input.runtimeTracking !== false && input.observation?.page.tracking === true
      ? input.observation
      : undefined;
  const tracker: Tracker | undefined =
    observation === undefined
      ? undefined
      : createObservationTracker({
          page: observation.page,
          source: observation.source,
          sites: observationSitesOf(observation.units),
          web,
          attempt: () => phase ?? provisionalPhase,
        });
  // Attachment hooks: every run of a module component and of a `For` row callback registers a host
  // (`RelaxedAttachmentHooks`); the JSX host records each element in its lexical host.
  const attachments = input.attachments;
  /** The units whose rows name hosts: the running revision's; the target's while an update applies. */
  let attachmentUnits = attachments?.units;
  if (attachments !== undefined) indexOccurrenceUnits(attachments.units);
  /**
   * Whether owners disposed now go because an update re-ran them: inside its synchronous apply or
   * revert, or with a held library instance it left behind. A deferred commit or an open preview
   * releases nothing as re-run; a host its own app removes then is released as removed.
   */
  const rerunning = (): boolean => phase !== undefined || releasingRerun;
  const removeRerunProbe = attachments?.registry.addRerunProbe(rerunning);
  /**
   * A host at `site` under the current owner with continuity token `token` (the registry's
   * CONTINUITY), released with it; null without a site or an owner.
   */
  const registerHost = (
    site: AuthoredSiteRef | undefined,
    token: () => object,
  ): InterpretedAttachmentHostV1 | null => {
    const owner = web.getOwner() as object | null;
    if (site === undefined || owner === null) return null;
    const registry = attachments!.registry;
    const host = registry.register(site, owner, token());
    web.onCleanup(() => {
      registry.releaseHost(host, rerunning());
    });
    return host;
  };
  /**
   * A component host's token: its instance's (`HotRecord.token`) when the run on top of the stack
   * is that instance's first invocation of `declaration`; fresh for a direct call.
   */
  const componentToken = (declaration: string) => (): object => {
    const run = runs[runs.length - 1];
    if (run === undefined || run.hosted || run.record.declaration !== declaration) return {};
    run.hosted = true;
    return (run.record.token ??= {});
  };
  /**
   * A `For` row host's token: the token of the one row of the predecessor run (`previousRows`) at
   * the same `For` (its origin through the update's correspondence), selector and key, the key
   * occurring once in both lists; fresh otherwise, and for a row of an unproved list. The row is
   * recorded in its run either way, so the next run of the instance can pair with it.
   */
  const rowToken = (): object => {
    const owner = web.getOwner() as object | null;
    const frame = owner === null ? undefined : rowFrames.get(owner);
    if (frame === undefined) return {};
    const run = frame.run;
    const row: RowIdentity = {
      forOrigin: frame.forOrigin,
      select: frame.select,
      list: frame.list,
      value: frame.value,
      memo: undefined,
    };
    let token: object | undefined;
    const previous = run.previousRows;
    const update =
      phase ??
      (provisionalPhase !== undefined && provisionalPhase.runs.includes(run)
        ? provisionalPhase
        : undefined);
    // Outside an update a row pairs only with a held row's token (a claim): a live row's token
    // belongs to that row, and nothing pays for pairing when nothing is held.
    const claiming = update === undefined && provisionalPhase === undefined;
    if (
      previous !== undefined &&
      previous.length > 0 &&
      (!claiming || attachments?.registry.holding === true)
    ) {
      const priorFor =
        update === undefined
          ? provisionalPhase === undefined
            ? row.forOrigin
            : provisionalPhase.pairs?.get(row.forOrigin)
          : update.kind === "reverting"
            ? row.forOrigin
            : update.pairs?.get(row.forOrigin);
      if (priorFor !== undefined && uniqueRow(row)) {
        const prior: RowIdentity = { ...row, forOrigin: priorFor, memo: undefined };
        const candidates = previous.filter(
          (candidate) =>
            (!claiming || attachments!.registry.isHeld(candidate.token)) &&
            sameRow(candidate.row, prior),
        );
        if (candidates.length === 1 && uniqueRow(candidates[0]!.row)) token = candidates[0]!.token;
      }
    }
    const entry: HostRow = { row, token: token ?? {} };
    const rows = run.rows;
    rows.push(entry);
    web.onCleanup(() => {
      // Outside an update the run's rows are its live rows, the ones its next run pairs with.
      if (phase !== undefined) return;
      const index = rows.indexOf(entry);
      if (index >= 0) rows.splice(index, 1);
    });
    return entry.token;
  };
  /** The declaration row of a module declaration. */
  const declarationSite = (modulePath: string, localName: string): AuthoredSiteRef | undefined => {
    const unit = attachmentUnits?.get(modulePath)?.unit;
    return unit === undefined ? undefined : unitRowsOf(unit).byDeclaration.get(localName);
  };
  const attachmentContext: JsxAttachmentContext | undefined =
    attachments === undefined
      ? undefined
      : {
          hooks: {
            // A module-level component's run is hosted by its declaration row; a nested one
            // hosts nothing.
            component: (closure) => {
              const declared = instance!.declarationOf(closure);
              return declared?.component === true
                ? registerHost(
                    declarationSite(declared.modulePath, declared.localName),
                    componentToken(`${declared.modulePath}#${declared.localName}`),
                  )
                : null;
            },
            // A keyed `For`'s only row callback is hosted by the `For` element's row.
            // A function written as a component element's content: a row host when the element's
            // roster head is the `For` binding (under any local name) and it is the only one.
            row: (occurrence, single) => {
              const row = occurrence === null ? undefined : occurrenceRowOf(occurrence)?.row;
              if (row?.head.kind !== "control-flow" || row.head.binding !== "For") return undefined;
              return single ? registerHost(row.ref, rowToken) : null;
            },
          },
          registry: attachments.registry,
          accessor: (scope) => instance!.attachmentScope(scope),
        };
  const projection = createClientInterpreterJsxHost(
    web,
    delegated,
    (abort) => fail("aborted", abort),
    (component, props, render, occurrence) => isolate(component, props, render, occurrence),
    tracker === undefined ? undefined : (node, occurrence) => tracker.element(node, occurrence),
    attachmentContext,
  );
  const invocation = profile.invocationResources;
  const newBudget = () => {
    let allocationUsed = 0;
    return {
      meter: new FuelMeter(invocation.fuel),
      alloc: allocationHook(invocation, (used) => {
        allocationUsed = used;
      }),
      get allocationUsed() {
        return allocationUsed;
      },
      reportedFuel: 0,
      reportedAllocation: 0,
      elapsedMs: 0,
      startedAt: 0,
      depth: 0,
    };
  };
  let budget: ReturnType<typeof newBudget> | undefined;
  let budgetReset: ReturnType<typeof setTimeout> | undefined;
  const clearBudget = (): void => {
    if (budgetReset !== undefined) clearTimeout(budgetReset);
    budgetReset = undefined;
    budget = undefined;
  };
  /**
   * Reset only after the browser gets a host task, never at a Promise reaction.
   * This also bounds callbacks stored by arbitrary host libraries, without
   * changing callback identity or guessing which native calls schedule them.
   */
  const currentBudget = (): ReturnType<typeof newBudget> => {
    if (budget === undefined) {
      budget = newBudget();
      budgetReset = setTimeout(clearBudget, 0);
    }
    return budget;
  };
  let requestSeq = 0;
  let depth = 0;
  /** The root's owner walk is running: entries record throws instead of propagating them. */
  let disposing = false;
  let disposed = false;
  let stopped: InterpreterHostAbort | undefined;
  const disposalThrows: unknown[] = [];
  let disposeRoot: (() => void) | undefined;
  const renderRoots = new Set<() => void>();
  let instance: RelaxedInterpreterInstance | undefined;
  /** Set while module initialization or an update's re-evaluation runs: entries during it share its frame. */
  let initializationFrame: InvocationFrame | undefined;

  const hydrationAbort = (): InterpreterHostAbort =>
    clientInterpreterAbort(
      clientInterpreterRenderDiagnostic("hydration-active", "a Solid hydration context is active"),
      "Client interpreter instances render client-only; refused under an active hydration context",
    );

  /** Report without letting a throwing listener replace the abort being routed. */
  const report = (failure: ClientInterpreterFailure): void => {
    try {
      input.onFailure(failure);
    } catch (error) {
      queueMicrotask(() => {
        throw error;
      });
    }
  };

  /** Mark the owner walk as running. Idempotent; also reached from an application owner's walk. */
  const beginDisposal = (): void => {
    if (!disposed) disposing = true;
  };

  /** After the owner walk: retire the interpreted instance, then report a recorded throw. */
  const finishDisposal = (): void => {
    if (disposed) return;
    clearBudget();
    disposed = true;
    disposing = false;
    projection.clearUnplaced();
    removeRerunProbe?.();
    // Held library instances have no owner in the walk that just completed.
    for (const library of [...retainedLibraries]) {
      try {
        disposeLibrary(library, false);
      } catch (error) {
        disposalThrows.push(error);
      }
    }
    liveLibrarySets.delete(retainedLibraries);
    tracker?.dispose();
    try {
      instance?.dispose();
    } finally {
      if (disposalThrows.length > 0) {
        const cause = disposalThrows[0];
        disposalThrows.length = 0;
        report({
          diagnostic: clientInterpreterStopDiagnostic(
            "cleanup-failed",
            identity,
            cause,
            input.hostDiagnostic,
          ),
          cause,
        });
      }
    }
  };

  const dispose = (owners: readonly (() => void)[] = []): void => {
    if (disposed) return;
    beginDisposal();
    try {
      for (const owner of owners) {
        try {
          owner();
        } catch (error) {
          disposalThrows.push(error);
        }
      }
      if (input.multipleViews === true) {
        for (const root of renderRoots) root();
        renderRoots.clear();
      } else disposeRoot?.();
    } finally {
      finishDisposal();
    }
  };

  /** This instance in {@link ABORT_OWNERS}; its activation id read when another instance throws. */
  const owner = {
    get activationId(): string {
      return identity.activationId;
    },
  };
  /** Marks an abort or refusal this instance minted or first caught as its own. */
  const claim = <E>(error: E): E => {
    if (typeof error === "object" && error !== null && !ABORT_OWNERS.has(error))
      ABORT_OWNERS.set(error, owner);
    return error;
  };
  /** An abort or refusal of another instance, met through a call into its code. */
  const foreign = (error: unknown): boolean => {
    if (typeof error !== "object" || error === null) return false;
    const by = ABORT_OWNERS.get(error);
    return by !== undefined && by !== owner;
  };
  /**
   * Another instance's abort as this instance meets it: an ordinary `Error` that names the
   * instance the abort belongs to and carries its message, the abort as `cause`. That instance
   * stopped (or was retired) already; this one does not stop for it.
   */
  const foreignThrow = (error: unknown): Error => {
    const code = codeOf(error);
    const message = componentCauseMessage(error) ?? "aborted";
    const by = ABORT_OWNERS.get(error as object)!.activationId;
    return new Error(
      `interpreter instance ${by} stopped this call: ${code === null ? message : `${code}: ${message}`}`,
      { cause: error },
    );
  };

  /**
   * Stop once: report, refuse every later entry, dispose at the next
   * microtask. While an update applies, a stop cause is that attempt's failure
   * instead: the update reverts and the instance keeps running.
   */
  const fail = (reason: "aborted" | "uncaught-error", cause: unknown): void => {
    // Another instance's abort, reaching a boundary of this one unrouted (native code under its
    // tree called the other's function): an uncaught error of this instance, never dropped.
    if (foreign(cause)) {
      cause = foreignThrow(cause);
      reason = "uncaught-error";
    } else if (isClientInterpreterAbort(cause)) claim(cause);
    if (phase?.kind === "applying") {
      phase.failure ??= { declaration: null, cause };
      return;
    }
    if (disposing || disposed || stopped !== undefined) return;
    const diagnostic = clientInterpreterStopDiagnostic(
      reason,
      identity,
      cause,
      input.hostDiagnostic,
    );
    stopped = claim(
      clientInterpreterAbort(diagnostic, `Client interpreter instance stopped (${reason})`),
    );
    queueMicrotask(dispose);
    report({ diagnostic, cause });
  };

  /** True while a stop refuses entries: stopped, and the root not yet disposing. */
  const refusing = (): boolean => stopped !== undefined && !disposing && !disposed;

  /**
   * One host-to-interpreted entry: a fresh frame over the shared host budget.
   * While the root disposes, a throw is recorded and the entry returns
   * undefined, so Solid's owner walk completes.
   */
  const enterWith = <T>(kind: keyof EntryCounts, run: (frame: InvocationFrame) => T): T => {
    if (!disposing) return enter(kind, run);
    try {
      return enter(kind, run);
    } catch (error) {
      disposalThrows.push(error);
      return undefined as T;
    }
  };

  const enter = <T>(kind: keyof EntryCounts, run: (frame: InvocationFrame) => T): T => {
    if (probing) throw PROBE_REFUSED;
    if (initializationFrame !== undefined) return run(initializationFrame);
    if (refusing()) throw stopped;
    if (!disposing && web.sharedConfig.hydrating === true) {
      const abort = hydrationAbort();
      fail("aborted", abort);
      throw abort;
    }
    entries[kind] += 1;
    depth += 1;
    // Disposal and synchronous update transactions keep finite entry budgets:
    // their cleanup/rollback must run even after a render exhausted its meter.
    // Deferred work cannot run until the transaction ends; it shares the ceiling.
    const resources = disposing || disposed || phase !== undefined ? newBudget() : currentBudget();
    if (resources.depth++ === 0) resources.startedAt = performance.now();
    let timedOut = false;
    const fuelAtStart = resources.meter.used;
    const allocationAtStart = resources.allocationUsed;
    const reportedFuelAtStart = resources.reportedFuel;
    const reportedAllocationAtStart = resources.reportedAllocation;
    const frame: InvocationFrame = Object.freeze({
      instanceId: identity.activationId,
      requestId: `${identity.activationId}:${++requestSeq}`,
      capabilities: Object.freeze({}),
      meter: resources.meter,
      alloc: resources.alloc,
      nowMs: Date.now(),
      cancelled: () => {
        if (resources.elapsedMs + performance.now() - resources.startedAt > invocation.deadlineMs)
          timedOut = true;
        return timedOut;
      },
    });
    let result: T;
    try {
      try {
        result = run(frame);
        // A final host call can spend the remaining time without reaching
        // another interpreter checkpoint before returning.
        if (frame.cancelled()) {
          throw clientInterpreterAbort(
            resourceDiagnostic("deadline-exceeded", invocation.deadlineMs),
            `Interpreted execution exceeded its ${invocation.deadlineMs} ms budget`,
          );
        }
      } finally {
        // Nested entries share the meter, but each charge is reported once.
        const fuel =
          resources.meter.used - fuelAtStart - (resources.reportedFuel - reportedFuelAtStart);
        const allocation =
          resources.allocationUsed -
          allocationAtStart -
          (resources.reportedAllocation - reportedAllocationAtStart);
        resources.reportedFuel += fuel;
        resources.reportedAllocation += allocation;
        input.onUsage?.({ phase: kind, fuel, allocation });
      }
    } catch (error) {
      depth -= 1;
      if (depth === 0) projection.clearUnplaced();
      throw route(error, timedOut, invocation.deadlineMs, "entry");
    } finally {
      // Count nested host re-entry once, and leave all suspended time out.
      if (--resources.depth === 0) resources.elapsedMs += performance.now() - resources.startedAt;
    }
    depth -= 1;
    if (depth === 0 && projection.unplaced() > 0) {
      projection.clearUnplaced();
      const abort = clientInterpreterAbort(
        clientInterpreterRenderDiagnostic(
          "adapter-invariant",
          "a non-root element was never placed in a parent template",
        ),
        "a non-root element was never placed in a parent template",
      );
      fail("aborted", abort);
      throw abort;
    }
    // A stop set during this entry (a nested entry, or a JSX-host refusal
    // outside any entry) must not hand this entry's result to a fallback.
    if (refusing()) throw stopped;
    return result;
  };

  /** The deadline abort for a KST_INTERPRETER_EVALUATION_INVALID whose frame's `cancelled()` reported the deadline. */
  const deadlineAbort = (
    error: unknown,
    timedOut: boolean,
    budget: number,
    what: string,
  ): unknown =>
    timedOut && isInterpError(error) && error.code === "KST_INTERPRETER_EVALUATION_INVALID"
      ? clientInterpreterAbort(
          resourceDiagnostic("deadline-exceeded", budget),
          `Interpreted ${what} exceeded its ${budget} ms deadline`,
        )
      : error;

  /**
   * Aborts stop the instance; ordinary throws pass with their identity. With `onRefused`, a retired
   * continuation's refusal is neither: it rejects its own async call and the instance keeps running.
   */
  const reportsRefusals = input.onRefused !== undefined;
  // These abort the current expression, but need not retire unrelated components. They remain
  // uncatchable by interpreted try/catch; only a host-owned rendering boundary contains them.
  const localRenderError = (error: unknown): boolean =>
    isInterpError(error) &&
    (error.code === "KST_UNBOUND_IDENTIFIER_AT_RUNTIME" ||
      error.code === "KST_INTERPRETED_FORM_UNSUPPORTED");
  const route = (error: unknown, timedOut: boolean, budget: number, what: string): unknown => {
    // A call into another instance's code met that instance's abort or refusal: an ordinary throw
    // to this instance's caller.
    if (foreign(error)) return foreignThrow(error);
    if (input.onComponentError !== undefined && localRenderError(error)) return error;
    if (!isClientInterpreterAbort(error) || (reportsRefusals && isContinuationRefusal(error)))
      return error;
    // Interpreted code called, itself or through host code, a closure of a retired run or of a
    // module that left the instance: only that call fails, and the calling component's boundary
    // shows its fallback. One a component run created names that component.
    if (reportsRefusals && isRetiredCallRefusal(error)) {
      // One refusal leaves every entry on its way out: reported at the first.
      if (!reportedCalls.has(error as object)) {
        reportedCalls.add(error as object);
        refused(error);
        const declaration = runOfRefusal(error);
        try {
          if (declaration !== undefined) input.onRetiredCall?.(error, declaration);
        } catch {
          /* reporting never changes the refusal */
        }
      }
      return error;
    }
    claim(error);
    const abort = claim(deadlineAbort(error, timedOut, budget, what));
    fail("aborted", abort);
    return abort;
  };

  /**
   * A stopped instance disposes at the next microtask; until then a held
   * cross-host function must not dispatch. One guard per cell, so a slot (and
   * every slot of one server entry) keeps one identity.
   */
  const crossHostGuards = new WeakMap<AnyFn, AnyFn>();
  const crossHostGuard = (cell: unknown): unknown => {
    if (typeof cell !== "function") return cell;
    let guard = crossHostGuards.get(cell as AnyFn);
    if (guard === undefined) {
      guard = (...args: unknown[]): unknown => {
        if (refusing()) throw stopped;
        return (cell as AnyFn)(...args);
      };
      // Router keys an unmanaged `action(save)` by its source's `url`: keep the reference's.
      const url: unknown = (cell as { readonly url?: unknown }).url;
      if (typeof url === "string") Object.defineProperty(guard, "url", { value: url });
      crossHostGuards.set(cell as AnyFn, guard);
    }
    return guard;
  };

  // ── In-place update: component indirection and state matching ──

  /** Component instances (and module declarations) on the synchronous stack of runs. */
  const runs: HotRun[] = [];
  /** The view's own parent position: the entry instance, matched again when the host boundary resets. */
  const viewRoot: HotParent = { children: [], previousChildren: undefined };
  /** Live component instances by declaration key. */
  const liveRecords = new Map<string, Set<HotRecord>>();
  /**
   * The lifetimes of component runs, with the instance that ran each (its lineage, not its record:
   * a retired closure a module keeps must not hold the record's graph), to recognize their
   * refusals once retired.
   */
  const runLifetimes = new WeakMap<object, Lineage>();
  /** Retired-call refusals already reported. */
  const reportedCalls = new WeakSet<object>();
  /** The declaration whose retired run `refusal` refuses a closure of, if any. */
  const runOfRefusal = (refusal: unknown): string | undefined => {
    const lifetime = retiredLifetimeOf(refusal);
    return lifetime === undefined ? undefined : runLifetimes.get(lifetime)?.declaration;
  };
  /** One version signal per component declaration that rendered: `[read, write]`. */
  const versions = new Map<
    string,
    readonly [() => number, (next: (n: number) => number) => void]
  >();
  /** Module declarations' state primitives, by `modulePath#names`. */
  const moduleRecords = new Map<string, HotRecord>();
  /** Module declaration runs of the current initialization or re-evaluation pass. */
  let moduleRuns: Map<string, HotRun> | undefined = new Map();
  /** Each component instance's memo owner and its current run: a child created later (a `Show` branch) finds its parent. */
  const runsByOwner = new WeakMap<object, HotRun>();
  const contextLedger = contextLedgerOf(web.setContextHook);
  /** The keys a re-claimed library instance keeps: its boundary forwards, its use frame is adopted. */
  const libraryKeptKeys: ReadonlySet<symbol> = new Set([web.boundaryKey, OBSERVATION_FRAME]);
  /** Live renders of interpreted closures no declaration owns (`const X = factory()`), by closure. */
  const anonymousLive = new Map<object, number>();
  /** Runtime tracking: the use frame `isolate` opened for the instance `hotInstance` creates next. */
  let claiming: ObservationFrame | undefined;
  /** The element occurrence of the use `isolate` renders, for the instance `hotInstance` creates next. */
  let using: RelaxedSourceOccurrence | null | undefined;

  /**
   * `late`: a held predecessor claimed after its update settled. Its children are held in turn, so
   * the new run's own child sites claim them.
   */
  const newRecord = (
    declaration: string,
    predecessor: HotRecord | undefined,
    origin: string | null = null,
    late = false,
  ): HotRecord => ({
    declaration,
    origin,
    ran: predecessor !== undefined,
    singleton: false,
    row: undefined,
    reused: predecessor !== undefined,
    committed: predecessor?.committed ?? [],
    committedChildren: predecessor === undefined || late ? [] : predecessor.committedChildren,
    committedRestarted: predecessor?.committedRestarted ?? [],
    committedLibraries: predecessor?.committedLibraries ?? [],
    held:
      predecessor === undefined
        ? []
        : late
          ? [...predecessor.committedChildren, ...predecessor.held]
          : predecessor.held,
    current: [],
    currentChildren: [],
    currentRestarted: [],
    currentLibraries: [],
    disposeRun: undefined,
    token: predecessor?.token,
    committedRows: predecessor?.committedRows ?? NO_ROWS,
    currentRows: NO_ROWS,
    lineage: predecessor?.lineage ?? { declaration },
    createdUnder: null,
  });

  const openRun = (record: HotRecord): HotRun => {
    const children =
      phase === undefined && provisionalPhase !== undefined
        ? record.currentChildren
        : record.committedChildren;
    return {
      record,
      previous: record.ran
        ? phase === undefined && provisionalPhase !== undefined
          ? record.current
          : record.committed
        : undefined,
      // Held children are matched like rendered ones by a re-run during an update.
      previousChildren: record.ran
        ? record.held.length === 0
          ? children
          : [...children, ...record.held]
        : undefined,
      created: [],
      children: [],
      restarted: [],
      previousLibraries: record.ran
        ? phase === undefined && provisionalPhase !== undefined
          ? record.currentLibraries
          : record.committedLibraries
        : undefined,
      libraries: [],
      lists: new Map(),
      listed: new Set(),
      alive: true,
      hosted: false,
      previousRows: record.ran
        ? phase === undefined && provisionalPhase !== undefined
          ? record.currentRows
          : record.committedRows
        : undefined,
      rows: [],
    };
  };

  const closeRun = (run: HotRun): void => {
    const record = run.record;
    record.ran = true;
    record.current = run.created;
    record.currentChildren = run.children;
    record.currentRestarted = run.restarted;
    record.currentLibraries = run.libraries;
    record.currentRows = run.rows;
    if (phase?.kind === "reverting" || (phase === undefined && provisionalPhase === undefined))
      promote(record);
    (phase ?? provisionalPhase)?.ran.add(record);
  };

  const promote = (record: HotRecord): void => {
    record.committed = record.current;
    record.committedChildren = record.currentChildren;
    record.committedRestarted = record.currentRestarted;
    record.committedLibraries = record.currentLibraries;
    record.committedRows = record.currentRows;
  };

  /**
   * An installed application component a run rendered is a native root of its own, created
   * afresh when the run re-runs, and so is a library component the run did not retain: their
   * native state is not carried, so they are reported reset.
   */
  const restartResets = (
    record: HotRecord,
    restarted: readonly Restart[],
    into: ClientInterpreterStateReset[],
  ): void => {
    restarted.forEach(({ name, primitive }, at) => {
      into.push(stateReset(record.declaration, primitive, kindIndex(restarted, at), name, false));
    });
  };

  /** The run whose memo owns `owner`, or one above it; a library root names its claimant's. */
  const runOf = (owner: object): HotRun | undefined => {
    for (let at = owner as OwnerLink | null; at !== null; at = at._parent ?? null) {
      const run = runsByOwner.get(at);
      if (run !== undefined) return run;
    }
    return undefined;
  };
  /**
   * Re-run, with their state, the live runs that own an owner of `readers`, which read a key their
   * record took (`retargetContexts`). A run re-run by a stale run above it is created again by that
   * re-run, which reads the new values; a parked run is a superseded one still on screen, which the
   * pass that parked it disposes.
   */
  const rereadContexts = (readers: readonly object[]): void => {
    const stale = new Set<HotRun>();
    for (const reader of readers) {
      const run = runOf(reader);
      if (run?.alive === true && run.owner !== undefined && !isParked(run.owner)) stale.add(run);
    }
    for (const run of stale) if (!rerunAbove(run, stale)) run.record.reread?.();
  };
  /**
   * Whether a run of `stale` above `run` re-creates it. The walk stops at a detached root (a
   * retained library instance, a placed view): a re-run claimant keeps what is under it.
   */
  const rerunAbove = (run: HotRun, stale: ReadonlySet<HotRun>): boolean => {
    for (let at = (run.owner as OwnerLink)._parent ?? null; at !== null; at = at._parent ?? null) {
      if (contextLedger.roots.has(at)) return false;
      const above = runsByOwner.get(at);
      if (above !== undefined && stale.has(above)) return true;
    }
    return false;
  };
  /** The innermost component run whose memo owns the current Solid owner. */
  const ownerRun = (): HotRun | undefined => {
    const owner = web.getOwner();
    return owner === null ? undefined : runOf(owner);
  };

  /** Whether a live run of the instance `lineage` names owns `owner`, or an owner above it. */
  const mountedAbove = (owner: OwnerLink | null, lineage: Lineage): boolean => {
    for (; owner !== null; owner = owner._parent ?? null) {
      const run = runsByOwner.get(owner);
      if (run !== undefined && run.alive && run.record.lineage === lineage) return true;
    }
    return false;
  };

  /** The innermost live component run, as a host call's scope (`ClientComponentRunScope`). */
  const componentRunScope = (): ClientComponentRunScope | undefined => {
    const run = ownerRun();
    if (run === undefined || !run.alive || run.owner === undefined) return undefined;
    if (run.scope === undefined) {
      const owner = run.owner;
      run.scope = Object.freeze({
        values: new Map<string, unknown>(),
        within: <T>(fn: () => T): T => web.runWithOwner(owner, fn),
      });
    }
    return run.scope;
  };

  /**
   * The run a state primitive belongs to: the innermost component run, else
   * the module declaration being evaluated. `site` is read first, before this
   * host call makes any other.
   */
  const stateRun = (
    site: ReturnType<RelaxedInterpreterInstance["hostCallSite"]>,
  ): HotRun | undefined => {
    const top = runs[runs.length - 1];
    if (top !== undefined) return top;
    if (site.module === null || moduleRuns === undefined) return undefined;
    const key = `${site.module.modulePath}#${site.module.declaration}`;
    let run = moduleRuns.get(key);
    if (run === undefined) {
      let record = moduleRecords.get(key);
      if (record === undefined) {
        record = newRecord(key, undefined);
        moduleRecords.set(key, record);
      }
      run = openRun(record);
      moduleRuns.set(key, run);
    }
    return run;
  };

  /**
   * `createSignal` / `createStore` as the interpreted code sees them. In a run, a
   * plain-value call carries only a uniquely corresponding source origin and
   * runtime instance of the same primitive. Unproved calls create fresh state.
   */
  const trackedPrimitive = (
    primitive: ClientInterpreterStatePrimitive,
    args: readonly unknown[],
    create: () => unknown,
    site: ReturnType<RelaxedInterpreterInstance["hostCallSite"]>,
  ): unknown => {
    const run = stateRun(site);
    if (run === undefined) return create();
    const derived = typeof args[0] === "function";
    const origin = originOf(site);
    // A revert re-runs the running revision against its own retained origins.
    // A run that joined a provisional update (a held child claimed in its window) carries the running revision's origins.
    const priorOrigin =
      origin === null
        ? undefined
        : phase?.kind === "reverting"
          ? origin
          : (sourcePairs?.get(origin) ??
            (phase !== undefined
              ? undefined
              : provisionalPhase?.runs.includes(run)
                ? provisionalPhase.pairs?.get(origin)
                : origin));
    const candidates =
      priorOrigin === undefined
        ? []
        : (run.previous?.filter((state) => state.origin === priorOrigin) ?? []);
    const previous = candidates.length === 1 ? candidates[0] : undefined;
    if (
      origin !== null &&
      run.created.some((state) => state.origin === origin) &&
      phase !== undefined &&
      run.created.some((state) => state.origin === origin && state.carried)
    ) {
      throw clientInterpreterAbort(
        clientInterpreterRenderDiagnostic(
          "adapter-invariant",
          "state source site has multiple runtime occurrences",
        ),
        "state continuity requires a unique runtime instance at its source site",
      );
    }
    if (
      !derived &&
      previous !== undefined &&
      previous.value !== undefined &&
      previous.primitive === primitive &&
      origin !== null
    ) {
      run.created.push({ ...previous, origin, carried: true });
      return previous.value;
    }
    const value = create();
    run.created.push({
      primitive,
      binding: site.binding,
      origin,
      carried: false,
      value: derived ? undefined : value,
    });
    // A revert's re-runs report what they did not carry too.
    if (run.previous !== undefined && phase !== undefined) {
      phase.resets.push(
        stateReset(
          run.record.declaration,
          primitive,
          kindIndex(run.created, run.created.length - 1),
          site.binding,
          derived,
        ),
      );
    }
    return value;
  };

  const versionOf = (declaration: string): (() => number) => {
    let version = versions.get(declaration);
    if (version === undefined) {
      version = web.createSignal(0) as readonly [
        () => number,
        (next: (n: number) => number) => void,
      ];
      versions.set(declaration, version);
    }
    return version[0];
  };

  const isNotReady = (error: unknown): boolean => error instanceof web.NotReadyError;

  /**
   * Keyed rows. A proved `For` (`keyedListSites`) records, on each row owner
   * it creates, the row value and the list it belongs to; `rowOf` gives a component instance the
   * identity of the one row between it and its parent run.
   */
  const rowFrames = new WeakMap<object, RowFrame>();
  /** Set while the adapter reads row values and lists: an authored entry then refuses unrun. */
  let probing = false;
  /**
   * Advanced when an update attempt starts, when it reverts, and when a claim pass starts: keys and
   * counts are read at most once per epoch and pass of their list.
   */
  let pairingEpoch = 0;
  /** Set from a claim pass's first late claim of a held row to the end of its synchronous job. */
  let claimPass = false;
  /**
   * Rows with state that a list released outside an update (held for it, absent or repeated once it
   * rendered), reported by the next revision update that lands (`applyUpdate`).
   */
  const lateResets: ClientInterpreterStateReset[] = [];

  /**
   * Read row keys without running authored code: an authored getter or Proxy trap the read reaches
   * refuses before it enters the interpreter ({@link enter}), and the read yields `fallback`.
   */
  const probe = <T>(read: () => T, fallback: T): T => {
    probing = true;
    try {
      return web.untrack(read);
    } catch {
      return fallback;
    } finally {
      probing = false;
    }
  };
  const keyOf = (item: unknown, select: readonly string[]): unknown => {
    let value = item;
    for (const name of select) {
      if ((typeof value !== "object" && typeof value !== "function") || value === null)
        return NO_ROW_KEY;
      value = Reflect.get(value, name);
    }
    return value;
  };
  /** A row's key, read now (a key mutated in place pairs by its current value). */
  const rowKey = (row: RowIdentity): unknown => {
    if (row.memo?.epoch !== pairingEpoch || row.memo.pass !== row.list.pass) {
      row.memo = {
        epoch: pairingEpoch,
        pass: row.list.pass,
        key: probe(() => keyOf(row.value(), row.list.select), NO_ROW_KEY),
      };
    }
    return row.memo.key;
  };
  /** The keys of a list's last `each`, counted when a pairing asks; null when a read refused. */
  const listCounts = (list: KeyedList): ReadonlyMap<unknown, number> | null => {
    if (list.counts?.epoch !== pairingEpoch) {
      list.counts = {
        epoch: pairingEpoch,
        counts: probe(() => {
          const counts = new Map<unknown, number>();
          const items = (list.each || []) as readonly unknown[];
          for (let index = 0, length = items.length; index < length; index++) {
            const key = keyOf(items[index], list.select);
            if (key === NO_ROW_KEY) return null;
            counts.set(key, (counts.get(key) ?? 0) + 1);
          }
          return counts;
        }, null),
      };
    }
    return list.counts.counts;
  };
  /** Whether `row`'s key occurs once in its list's last pass. */
  const uniqueRow = (row: RowIdentity | undefined): boolean => {
    if (row === undefined) return false;
    const key = rowKey(row);
    return key !== NO_ROW_KEY && listCounts(row.list)?.get(key) === 1;
  };
  /** Same row position: both without a row, or the same list, selector and readable key. */
  const sameRow = (a: RowIdentity | undefined, b: RowIdentity | undefined): boolean => {
    if (a === undefined || b === undefined) return a === b;
    if (a.forOrigin !== b.forOrigin || a.select !== b.select) return false;
    const key = rowKey(a);
    return key !== NO_ROW_KEY && sameKey(key, rowKey(b));
  };

  /**
   * The props of a `For` that `run` renders. Every such list is registered on the run by origin,
   * with its selector when it sits at a proved keyed list site of the run's own declaration (the
   * commit holds previous rows only for a proved successor with the same selector). A proved list
   * records each row's frame; `each`, `keyed` and `children` are read exactly when, and as often as,
   * the list reads them, and no key is read until a pairing asks.
   */
  const keyedListProps = (
    props: object,
    site: ReturnType<RelaxedInterpreterInstance["hostCallSite"]>,
    run: HotRun,
    occurrence: RelaxedSourceOccurrence | null | undefined,
  ): object | undefined => {
    const module = site.modulePath === null ? undefined : placementModules.get(site.modulePath);
    const forOrigin =
      module === undefined || site.callNode === null ? null : originOf(site, occurrence);
    if (forOrigin === null) return undefined;
    const proved =
      `${site.modulePath}#${lexicalOwnerOf(site)}` !== run.record.declaration
        ? undefined
        : keyedListSites(module!).lists.get(site.callNode!.id);
    const select = proved === undefined ? null : JSON.stringify(proved.select);
    run.lists.set(forOrigin, select);
    if (proved === undefined) {
      // An unproved successor ends the holds of this list.
      if (phase === undefined && provisionalPhase === undefined)
        releaseHeldRows(run, forOrigin, undefined);
      return undefined;
    }
    const forNode = site.callNode!.id;
    const list: KeyedList = { select: proved.select, each: undefined, pass: 0, counts: undefined };
    const rows = (callback: unknown): unknown =>
      typeof callback !== "function"
        ? callback
        : new Proxy(callback, {
            apply: (target, receiver, args: unknown[]) => {
              const owner = web.getOwner();
              if (owner !== null) {
                const item = args[0];
                const value = proved.accessor ? (item as () => unknown) : () => item;
                rowFrames.set(owner, { run, forNode, forOrigin, select: select!, list, value });
              }
              return Reflect.apply(target as AnyFn, receiver, args);
            },
          });
    return new Proxy(props, {
      get: (target, key) => {
        const value = Reflect.get(target, key);
        if (key === "children") return rows(value);
        if (key === "each") {
          list.each = value;
          list.pass++;
          list.counts = undefined;
          run.listed.add(forOrigin);
          if (phase === undefined && provisionalPhase === undefined)
            releaseHeldRows(run, forOrigin, list);
        }
        return value;
      },
    });
  };

  /**
   * A pass of a list outside an update ends the holds of rows held for it: the rows this pass
   * creates claim those whose key the list holds once, under the same selector; the others are
   * released as rows the list removed, so a key that returns later starts fresh, and their state is
   * reported with the next update. `list` undefined: an unproved list, which claims none.
   */
  const releaseHeldRows = (run: HotRun, forOrigin: string, list: KeyedList | undefined): void => {
    const record = run.record;
    if (!record.held.some((child) => child.row?.forOrigin === forOrigin)) return;
    // The held rows' keys are read again for this pass: one may have changed in place since.
    for (const child of record.held)
      if (child.row?.forOrigin === forOrigin) child.row.memo = undefined;
    const select = list === undefined ? undefined : JSON.stringify(list.select);
    const counts = list === undefined ? null : listCounts(list);
    const released = record.held.filter((child) => {
      if (child.row?.forOrigin !== forOrigin) return false;
      if (child.row.select !== select || counts === null || !uniqueRow(child.row)) return true;
      const key = rowKey(child.row);
      return key === NO_ROW_KEY || counts.get(key) !== 1;
    });
    if (released.length === 0) return;
    record.held = record.held.filter((child) => !released.includes(child));
    for (const child of released) dropped(child, lateResets);
    syncHeld();
    for (const held of heldRecords(released)) {
      for (const library of [...held.committedLibraries])
        if (library.claimant === undefined) disposeLibrary(library, true);
    }
  };

  /**
   * The row identity of a component instance at a keyed row site of its parent run's declaration:
   * exactly one row frame between the current owner and that run, of a list whose callback creates
   * the site directly. Any other instance has none.
   */
  const rowOf = (
    site: ReturnType<RelaxedInterpreterInstance["hostCallSite"]>,
    parentRun: HotRun,
    module: NfRecordView["modules"][number],
  ): RowIdentity | undefined => {
    const lists =
      site.callNode === null ? undefined : keyedListSites(module).rows.get(site.callNode.id);
    if (lists === undefined) return undefined;
    let frame: RowFrame | undefined;
    for (
      let owner = web.getOwner() as OwnerLink | null;
      owner !== null;
      owner = owner._parent ?? null
    ) {
      const found = rowFrames.get(owner);
      if (found !== undefined) {
        if (frame !== undefined) return undefined;
        frame = found;
      }
      const run = runsByOwner.get(owner);
      if (run === undefined) continue;
      if (
        run !== parentRun ||
        frame === undefined ||
        frame.run !== parentRun ||
        !lists.has(frame.forNode)
      )
        return undefined;
      return {
        forOrigin: frame.forOrigin,
        select: frame.select,
        list: frame.list,
        value: frame.value,
        memo: undefined,
      };
    }
    return undefined;
  };

  /**
   * One live instance of a module-level component: a memo that reads the
   * declaration's version and renders untracked, under the current owner. The
   * first run's throw propagates synchronously, as a component body's does.
   * A later run (an update's) records its throw as the attempt's failure.
   *
   * Each run has a lifetime of its own: `render` binds the closures the body
   * creates to it. An update that commits retires the runs it superseded; one
   * that reverts retires its own attempt's runs. A retired run's closure
   * refuses KST_INTERPRETER_EVALUATION_INVALID (`superseded-run`) wherever it was kept.
   *
   * `parent` is the position that creates the instance: the view root, the
   * run on the synchronous stack, or the run whose memo owns the current
   * owner (a child a `Show` or `For` creates after its parent's body
   * returned). An update matches a child only through unique source correspondence
   * within that actual runtime parent, and a keyed row also through its unique key (`rowOf`).
   *
   * With component containment (`onComponentError`), a KST_INTERPRETER_EVALUATION_INVALID refusal of a retired run of
   * this instance or a mounted ancestor reaching the instance after its update settled (a closure
   * of the superseded run kept past the commit) is reported and the instance renders again with
   * fresh state, once per retired run. Another refusal of the same run escalates to the parent, up
   * to the instance whose run it was, which shows its fallback. A refusal of any other instance's
   * retired run (a reverted preview's or a sibling's callback a module kept), or a call a host
   * made into code of a module that left the instance (`supersededRefusal`), is reported and the
   * instance shows its fallback: fresh state would call the closure again.
   */
  /**
   * Whether an automatic boundary hands `cause` to an enclosing authored `Errored`, as in stock
   * Solid (`component-error-handoff.ts`), when one encloses it. While an update applies or a reveal
   * propagates, only a managed read's failure, as after a commit (`isManagedQueryFailure`): any
   * other failure must revert the update, not show an authored fallback over a committed revision.
   */
  const handsOffCause = (cause: unknown): boolean =>
    (isManagedQueryFailure(cause) ||
      (phase?.kind !== "applying" && !componentErrorsMustPropagate())) &&
    retiredLifetimeOf(cause) === undefined &&
    !isNotReady(cause) &&
    (!isClientInterpreterAbort(cause) || localRenderError(cause)) &&
    input.hostDiagnostic?.(cause)?.fault !== "system";
  const handsOff = (record: KernelBoundary | undefined, cause: unknown): boolean =>
    record !== undefined && handsOffCause(cause) && authoredErrorBoundaryEncloses(record);

  const hotInstance = (
    declaration: string,
    render: (run: RelaxedRunLifetime) => unknown,
    at: HotParent | undefined,
  ): unknown => {
    const claimed = claiming;
    claiming = undefined;
    const occurrence = using;
    using = undefined;
    const parent = at ?? runs[runs.length - 1] ?? ownerRun();
    const site = instance!.hostCallSite();
    const entry = at?.entryDeclaration === declaration;
    const origin = entry ? `entry:${declaration}` : originOf(site, occurrence);
    const module = site.modulePath === null ? undefined : placementModules.get(site.modulePath);
    const parentRun = at === undefined ? (runs[runs.length - 1] ?? ownerRun()) : undefined;
    const sameOwner =
      parentRun !== undefined &&
      `${site.modulePath}#${lexicalOwnerOf(site)}` === parentRun.record.declaration;
    const singleton =
      entry ||
      (sameOwner &&
        module !== undefined &&
        site.callNode !== null &&
        singletonComponentSites(module).has(site.callNode.id));
    const row =
      singleton || !sameOwner || module === undefined ? undefined : rowOf(site, parentRun!, module);
    let predecessor: HotRecord | undefined;
    let late = false;
    // During an update, and while it stays provisional in one of its re-runs (a branch that renders
    // after async data), a child matches a previous child of its parent run.
    const update =
      phase ??
      (provisionalPhase !== undefined && provisionalPhase.runs.includes(parent as HotRun)
        ? provisionalPhase
        : undefined);
    if (parent !== undefined && update !== undefined) {
      const priorOrigin =
        origin === null
          ? undefined
          : entry || update.kind === "reverting"
            ? origin
            : update.pairs?.get(origin);
      // A keyed row pairs only with the row of its key in the corresponding list, under the same key
      // selector, and only while that key is unique in both lists (duplicates reset).
      const priorFor =
        row === undefined
          ? undefined
          : update.kind === "reverting"
            ? row.forOrigin
            : update.pairs?.get(row.forOrigin);
      const priorRow =
        row === undefined || priorFor === undefined || !uniqueRow(row)
          ? undefined
          : { ...row, forOrigin: priorFor };
      const candidates =
        priorOrigin === undefined || (row !== undefined && priorRow === undefined)
          ? []
          : (parent.previousChildren?.filter(
              (candidate) =>
                candidate.origin === priorOrigin &&
                candidate.declaration === declaration &&
                sameRow(candidate.row, priorRow),
            ) ?? []);
      if (
        (singleton
          ? candidates[0]?.singleton === true
          : priorRow !== undefined && uniqueRow(candidates[0]?.row)) &&
        candidates.length === 1 &&
        !update.matched.has(candidates[0]!) &&
        !parent.children.some((child) => child.origin === origin && sameRow(child.row, row))
      ) {
        predecessor = candidates[0];
        update.matched.add(predecessor!);
      } else if (
        origin !== null &&
        parent.children.some(
          (child) => child.origin === origin && child.reused && sameRow(child.row, row),
        )
      ) {
        throw clientInterpreterAbort(
          clientInterpreterRenderDiagnostic(
            "adapter-invariant",
            "component source site has multiple runtime occurrences",
          ),
          `component continuity requires a unique runtime instance at its source site: ${declaration} at ${origin} under ${"record" in parent ? (parent as HotRun).record.declaration : "the view root"}`,
        );
      }
    } else if (
      parent !== undefined &&
      "record" in parent &&
      phase === undefined &&
      (singleton || row !== undefined) &&
      origin !== null
    ) {
      // Outside an update: the one held child of the parent's record at this site (and row key). Its
      // origins are the running revision's, so in a provisional update's window they map through its pairs.
      const prior = (at: string): string | undefined =>
        provisionalPhase === undefined ? at : provisionalPhase.pairs?.get(at);
      const held = (parent as HotRun).record.held;
      const priorFor = row === undefined ? undefined : prior(row.forOrigin);
      // A row reads keys only while its list holds rows: ordinary rendering pairs nothing.
      if (
        row === undefined ||
        (priorFor !== undefined && held.some((child) => child.row?.forOrigin === priorFor))
      ) {
        // Outside an update a key can change in place between passes: a claim pass reads keys and
        // counts afresh once, then keeps them for its other claims.
        if (row !== undefined && !claimPass) {
          claimPass = true;
          pairingEpoch++;
          queueMicrotask(() => {
            claimPass = false;
          });
        }
        const priorOrigin = prior(origin);
        const claim = (): HotRecord | undefined => {
          const priorRow =
            row === undefined || !uniqueRow(row) ? undefined : { ...row, forOrigin: priorFor! };
          const candidates =
            row !== undefined && priorRow === undefined
              ? []
              : held.filter(
                  (candidate) =>
                    candidate.origin === priorOrigin &&
                    candidate.declaration === declaration &&
                    sameRow(candidate.row, priorRow),
                );
          return candidates.length === 1 &&
            (row === undefined || uniqueRow(candidates[0]!.row)) &&
            !parent.children.some((child) => child.origin === origin && sameRow(child.row, row))
            ? candidates[0]
            : undefined;
        };
        let found = claim();
        // The cache may predate a change made in this job (code run between two flushes): the claiming
        // row's key read now must be among the counted keys, and the claimed row's cached key must be
        // its key now. Otherwise the pass's keys and counts are read again, once, and the claim retried.
        if (
          row !== undefined &&
          (listCounts(row.list)?.has(rowKey(row)) === false ||
            (found !== undefined &&
              !sameKey(
                probe(() => keyOf(found!.row!.value(), found!.row!.list.select), NO_ROW_KEY),
                rowKey(found.row!),
              )))
        ) {
          pairingEpoch++;
          found = claim();
        }
        if (found !== undefined) {
          predecessor = found;
          held.splice(held.indexOf(found), 1);
          late = true;
        }
      }
    }
    const record = newRecord(declaration, predecessor, origin, late);
    record.createdUnder = web.getOwner() as OwnerLink | null;
    record.singleton = singleton;
    record.row = row;
    // Matched in a provisional update's window: the run reads its predecessor's kept state and joins
    // the update, whose pairs map its primitives, children and library instances, and whose commit
    // promotes it.
    const joins =
      phase === undefined && provisionalPhase !== undefined && predecessor !== undefined;
    if (joins) {
      record.current = record.committed;
      record.currentChildren = record.committedChildren;
      record.currentRestarted = record.committedRestarted;
      record.currentLibraries = record.committedLibraries;
      record.currentRows = record.committedRows;
    }
    parent?.children.push(record);
    let live = liveRecords.get(declaration);
    if (live === undefined) {
      live = new Set();
      liveRecords.set(declaration, live);
    }
    const instances = live;
    instances.add(record);
    // A claimed use is its own; a view's entry takes its placement's kind; any other call of a
    // component's host (a package's `createComponent`, `<Dynamic>`, `lazy()`) has none. A direct
    // `Comp(props)` call mounts no instance.
    const observed = tracker?.instance(
      record,
      declaration,
      predecessor,
      claimed,
      undefined,
      claimed !== undefined ? "use" : entry ? (at!.mount ?? "other") : "other",
    );
    web.onCleanup(() => {
      tracker?.gone(record);
      instances.delete(record);
      // Outside an update the parent's list is its live children, the positions the next update matches.
      if (phase === undefined && parent !== undefined) {
        const index = parent.children.indexOf(record);
        if (index >= 0) parent.children.splice(index, 1);
      }
      // A holder unmounting outside an update drops what it held.
      if (phase === undefined && provisionalPhase === undefined && record.held.length > 0)
        scheduleHeldSync();
    });
    const version = versionOf(declaration);
    // Bumped to run the instance again: afresh after `forgetRuns` (a remount), else with its state.
    const again = web.createSignal(0, { ownedWrite: true }) as readonly [
      () => number,
      (next: (n: number) => number) => void,
    ];
    record.reread = () => again[1]((n) => n + 1);
    let remountedFor: object | undefined;
    const renderNode = () => {
      let first = true;
      let thrown: { readonly error: unknown } | undefined;
      // The memo and root reset the strict-read label native `createComponent` set, so a body read of
      // a pending async value would subscribe the memo and re-run the body each time a fresh value
      // settles. Restoring the label throws `PENDING_ASYNC_UNTRACKED_READ`, as native does.
      const strictReadLabel = `<${declaration.slice(declaration.indexOf("#") + 1)}>`;
      const node = web.memo(() => {
        version();
        again[0]();
        const initial = first;
        first = false;
        const runner = initial ? web.getOwner() : null;
        const lifetime = instance!.runLifetime();
        runLifetimes.set(lifetime, record.lineage);
        // The run owns a disposable subtree so updates can clean it up while its
        // module bindings are still installed, before applying/reverting the graph.
        return web.createRoot((disposeRun) => {
          record.disposeRun = () => {
            record.disposeRun = undefined;
            disposeRun();
          };
          const activeUpdate = phase ?? provisionalPhase;
          if (activeUpdate?.kind === "applying") activeUpdate.attempted.push(lifetime);
          web.onCleanup(() => {
            const activeUpdate = phase ?? provisionalPhase;
            if (activeUpdate?.kind === "applying") activeUpdate.superseded.push(lifetime);
          });
          const owner = web.getOwner();
          if (observed !== undefined) tracker!.enterRun(observed, runner ?? undefined);
          return web.untrack(() => {
            // The previous run's installed components and unretained library components were disposed with it.
            if (phase !== undefined && record.ran)
              restartResets(record, record.committedRestarted, phase.resets);
            const run = openRun(record);
            if (owner !== null) {
              runsByOwner.set(owner, run);
              run.owner = owner;
            }
            web.onCleanup(() => endRun(run));
            if (phase !== undefined) phase.runs.push(run);
            else if (initial && joins) provisionalPhase?.runs.push(run);
            runs.push(run);
            input.onComponentRun?.(declaration);
            try {
              // Attachment hooks: this run is a host (its declaration row, under its own owner),
              // claimed by the component's invocation scope.
              return render(lifetime);
            } catch (error) {
              if (initial && input.onComponentError === undefined) {
                thrown = { error };
                return undefined;
              }
              // A managed read's failure reaches the boundary, which never counts it as the update's.
              if (isNotReady(error) || phase?.kind !== "applying" || isManagedQueryFailure(error))
                throw error;
              if (phase.failure === undefined) phase.failure = { declaration, cause: error };
              else if (phase.failure.declaration === null && phase.failure.cause === error)
                phase.failure.declaration = declaration;
              return undefined;
            } finally {
              runs.pop();
              closeRun(run);
            }
          }, strictReadLabel);
        });
      });
      if (thrown !== undefined) throw thrown.error;
      return node;
    };
    if (input.onComponentError === undefined) return renderNode();
    const renderAgain = (): void => {
      if (!instances.has(record) || disposing || disposed || stopped !== undefined) return;
      forgetRuns(record);
      syncHeld();
      again[1]((n) => n + 1);
      web.flush();
    };
    let boundaryRecord: KernelBoundary | undefined;
    const passThrough = (cause: unknown): boolean => handsOff(boundaryRecord, cause);
    // An app `Errored` collected a component error this boundary would have contained: what its
    // fallback would do. A reveal or an applying update records it and reverts; otherwise the same
    // report. A managed read's failure fails no reveal or update, and is reported here only when
    // the server function's own code failed (`serverCodeFaultOf`): the read reports a host or
    // transport fault itself, and an answer its author wrote is not reported.
    const reportAppCaught = (cause: unknown): boolean => {
      if (isManagedQueryFailure(cause)) {
        if (serverCodeFaultOf(cause) === undefined) return false;
        web.untrack(() => input.onComponentError!(declaration, cause));
        return true;
      }
      if (isNotReady(cause) || (isClientInterpreterAbort(cause) && !localRenderError(cause)))
        return false;
      if (sinkPropagatedComponentError(cause)) return true;
      if (phase?.kind === "applying") {
        phase.failure ??= { declaration, cause };
        return true;
      }
      if (!handsOffCause(cause)) return false;
      web.untrack(() => input.onComponentError!(declaration, cause));
      return true;
    };
    // Where the instance is created: its mounted ancestors' runs own this owner or one above it.
    const createdIn = web.getOwner() as OwnerLink | null;
    return web.createErrorBoundary(
      () => {
        boundaryRecord ??= markAutomaticErrorBoundary(
          kernelBoundaryOf(web.boundaryKey, web.getOwner()),
          reportAppCaught,
        );
        return renderNode();
      },
      (error, reset) => {
        const thrown = error();
        // Another instance's abort, met here without this instance's entry routing it (native
        // code under the component called the other's function): an ordinary error of the
        // component.
        const cause = foreign(thrown) ? foreignThrow(thrown) : thrown;
        const retiredRun =
          phase === undefined && provisionalPhase === undefined
            ? retiredLifetimeOf(cause)
            : undefined;
        const ranBy = retiredRun === undefined ? undefined : runLifetimes.get(retiredRun);
        if (ranBy !== undefined) {
          const owns = ranBy === record.lineage;
          // A closure of a retired run of this instance or a mounted ancestor, kept in this
          // instance's state: fresh state takes the current run's instead.
          if (owns || mountedAbove(createdIn, ranBy)) {
            if (retiredRun !== remountedFor) {
              remountedFor = retiredRun;
              input.onComponentError!(declaration, cause);
              queueMicrotask(renderAgain);
              return undefined;
            }
            // A repeat: kept outside the instances (a module's listener array), so no remount drops
            // it. It goes up to the instance whose run created it, which shows its fallback.
            if (owns) {
              input.onComponentError!(declaration, cause);
              return componentErrorFallback(declaration);
            }
          } else {
            // Any other instance's (a reverted preview's, or a sibling's a module kept): fresh state
            // would call it again, so only this render fails.
            input.onComponentError!(declaration, cause);
            return componentErrorFallback(declaration);
          }
        } else if (retiredRun !== undefined && isRetiredCallRefusal(cause)) {
          // A call into code no component run made that has ended: a reverted preview's module
          // code, or a module an update removed, which a host kept. Fresh state would call it
          // again, so only this render fails.
          input.onComponentError!(declaration, cause);
          return componentErrorFallback(declaration);
        }
        // A reveal records the failure, system faults included, and rolls back; its commit throws
        // the coded fault itself (`withComponentErrorPropagation`). An abort is not recorded: the
        // instance already stopped and reported it, which no rollback undoes. A managed read's
        // failure is its entry's, not the update's: the boundary contains it, as after a commit.
        const aborted = isClientInterpreterAbort(cause) && !localRenderError(cause);
        const readFailure = isManagedQueryFailure(cause);
        if (!isNotReady(cause) && !aborted && !readFailure && sinkPropagatedComponentError(cause))
          return undefined;
        if (
          (componentErrorsMustPropagate() && !readFailure) ||
          isNotReady(cause) ||
          aborted ||
          input.hostDiagnostic?.(cause)?.fault === "system"
        )
          throw cause;
        if (phase?.kind === "applying" && !readFailure) {
          phase.failure ??= { declaration, cause };
          return undefined;
        }
        input.onComponentError!(declaration, cause);
        // The server could not be reached: the code did not fail, and a retry can recover. A
        // retry re-runs the failed render, not the body, so the contained failure is no longer
        // current (`onComponentRun`); a read that fails again reports it again.
        if (readFailure && isUnavailableReadFailure(cause)) {
          const shown = unavailableReadFallback(declaration, () => {
            input.onComponentRun?.(declaration);
            reset();
          });
          web.onCleanup(shown.dispose);
          return shown.element;
        }
        return componentErrorFallback(declaration);
      },
      { passThrough },
    );
  };

  /** Every primitive of `record` and its children, reported as not carried. */
  const dropped = (record: HotRecord, into: ClientInterpreterStateReset[]): void => {
    record.committed.forEach((state, at) => {
      if (state.cleared) return;
      into.push(
        stateReset(
          record.declaration,
          state.primitive,
          kindIndex(record.committed, at),
          state.binding,
          state.value === undefined,
        ),
      );
    });
    restartResets(record, record.committedRestarted, into);
    for (const child of [...record.committedChildren, ...record.held]) dropped(child, into);
  };

  // ── Library component instances ──

  /** Every retained library instance, rendered or held. */
  const retainedLibraries = new Set<LibraryInstance>();
  /** Each retained instance by the detached root that owns it. */
  const libraryRoots = new WeakMap<object, LibraryInstance>();
  liveLibrarySets.add(retainedLibraries);

  /** No live run renders it: its claim ended, or the run that claimed it is gone. */
  const unclaimed = (library: LibraryInstance): boolean =>
    library.claimant === undefined || !library.claimant.alive;

  /** `rerun`: an update left it behind (held, dropped, claimed late), not its own app. */
  const disposeLibrary = (library: LibraryInstance, rerun: boolean): void => {
    if (library.disposed) return;
    library.disposed = true;
    retainedLibraries.delete(library);
    const index = library.pool.libraries.indexOf(library);
    if (index >= 0) library.pool.libraries.splice(index, 1);
    const outer = releasingRerun;
    releasingRerun = rerun || outer;
    try {
      library.dispose();
    } finally {
      releasingRerun = outer;
    }
  };

  /**
   * The owner that rendered `library` was disposed. During an update the instance is held: the
   * re-run may adopt it, and the update's commit or revert settles it. Otherwise it unmounts.
   */
  const releaseLibrary = (library: LibraryInstance, claim: object): void => {
    if (library.claim !== claim || library.disposed) return;
    library.claimant = undefined;
    const update = phase ?? provisionalPhase;
    if (update === undefined) disposeLibrary(library, false);
    else {
      library.heldBy = update;
      library.heldInPhase = phase !== undefined;
    }
  };

  /** A run's subtree was disposed. Outside an update, the instances it holds unmount with it. */
  const endRun = (run: HotRun): void => {
    run.alive = false;
    if ((phase ?? provisionalPhase) !== undefined) return;
    for (const library of [...run.libraries])
      if (library.pool === run && library.claimant === undefined) disposeLibrary(library, false);
    // A late-claimed predecessor's instances this run did not claim.
    for (const library of run.previousLibraries ?? [])
      if (library.claimant === undefined && !library.pool.alive) disposeLibrary(library, true);
    for (const held of heldRecords(run.record.held)) {
      for (const library of [...held.committedLibraries])
        if (library.claimant === undefined) disposeLibrary(library, true);
    }
  };

  /** `records` and every record held below them: their children and held children. */
  const heldRecords = (
    records: readonly HotRecord[],
    into = new Set<HotRecord>(),
  ): Set<HotRecord> => {
    for (const record of records) {
      if (into.has(record)) continue;
      into.add(record);
      heldRecords(record.committedChildren, into);
      heldRecords(record.held, into);
    }
    return into;
  };

  /**
   * Record a component `run` creates afresh on every run. An unmount outside an update (a row
   * removed) forgets it; an update's re-run reports the ones its predecessor created.
   */
  const restart = (run: HotRun, entry: Restart): void => {
    run.restarted.push(entry);
    web.onCleanup(() => {
      const update = phase ?? provisionalPhase;
      if (update !== undefined) {
        goneRestarts.set(entry, [run, update]);
        return;
      }
      const index = run.restarted.indexOf(entry);
      if (index >= 0) run.restarted.splice(index, 1);
    });
  };
  /** Restarted components unmounted during an update: its settle forgets those of live runs. */
  const goneRestarts = new Map<Restart, readonly [HotRun, UpdatePhase]>();
  const forgetGoneRestarts = (attempt: UpdatePhase): void => {
    for (const [entry, [run, update]] of goneRestarts) {
      if (update !== attempt) continue;
      goneRestarts.delete(entry);
      if (!run.alive) continue;
      const index = run.restarted.indexOf(entry);
      if (index >= 0) run.restarted.splice(index, 1);
    }
  };

  /**
   * Render `component` under a root detached from the claiming owner's disposal (`child-owner.ts`
   * `createEntry` is the ESM form). The root takes a copy of the claimant's context record whose
   * boundary forwards to the current claimant's boundary, and its computational parent, so
   * providers, `Loading` and error delivery behave as for an inline child.
   */
  const retainLibrary = (
    component: unknown,
    props: object,
    origin: string,
    name: string,
    run: HotRun,
    attempt: UpdatePhase | undefined,
    frame: ObservationFrame | undefined,
  ): LibraryInstance => {
    const claimant = web.getOwner() as RetainingOwner | null;
    const boundary =
      claimant === null ? undefined : new ClaimantBoundary(web.boundaryKey, claimant);
    const forwarded = forwardedProps(web, props);
    let library: LibraryInstance | undefined;
    let disposeRoot: (() => void) | undefined;
    let root: RetainingOwner | undefined;
    try {
      web.runWithOwner(null, () =>
        web.createRoot((dispose) => {
          disposeRoot = dispose;
          root = web.getOwner() as RetainingOwner;
          root._parentComputed = computationalParent(claimant);
          if (claimant !== null) {
            root._context = boundary!.context(claimant._context);
            // Kept inside a view or library instance whose records take new values: so does it.
            const detached = root;
            contextLedger.roots.set(detached, claimant);
            web.onCleanup(() => contextLedger.roots.delete(detached));
          }
          runsByOwner.set(root, run);
          const created: LibraryInstance = {
            component,
            origin,
            claimOrigin: undefined,
            name,
            value: undefined,
            root,
            frame,
            forward: forwarded.forward,
            props: forwarded.props,
            before: undefined,
            adopts: forwarded.adopts,
            retarget: (owner) => {
              boundary?.retarget(owner as RetainingOwner | null);
              root!._parentComputed = computationalParent(owner as RetainingOwner | null);
              if (owner === null || claimant === null) return;
              // Its new claimant's values, as an adopted view takes them (`graphOf` `adopt`); its use
              // frame follows the claim's by `tracker.adopt`.
              contextLedger.roots.set(root!, owner as RetainingOwner);
              const readers = retargetContexts(
                contextLedger,
                root!,
                (owner as RetainingOwner)._context,
                libraryKeptKeys,
              );
              if (readers !== undefined) rereadContexts(readers);
            },
            claimant: run,
            pool: run,
            attempt,
            heldBy: undefined,
            heldInPhase: false,
            claim: {},
            disposed: false,
            dispose: () => {
              root!._parentComputed = null;
              try {
                dispose();
              } finally {
                // The root is detached: disposing it does not remove the node a parent inserted.
                const value = created.value;
                if (value instanceof Node && value.parentNode !== null)
                  value.parentNode.removeChild(value);
              }
            },
          };
          library = created;
          libraryRoots.set(root, created);
          // Before its body runs: instances its children create follow it in creation order.
          run.libraries.push(created);
          retainedLibraries.add(created);
          const rendered = web.createComponent(component, forwarded.view);
          // A function value (a provider's lazy memo, a returned accessor) is read under the root
          // for the instance's lifetime, not only by the claimant's insert: a lazy memo left
          // unobserved between claims is disposed with what it created (BUGS #1577).
          created.value =
            typeof rendered === "function"
              ? web.memo(() => (rendered as () => unknown)())
              : rendered;
        }),
      );
    } catch (error) {
      if (root !== undefined) root._parentComputed = null;
      if (library !== undefined) {
        retainedLibraries.delete(library);
        run.libraries.splice(run.libraries.indexOf(library), 1);
      }
      disposeRoot?.();
      throw error;
    }
    return library!;
  };

  /**
   * A library component position in `run`. At a proved single source site of the run's own
   * declaration (the rule `hotInstance` applies to interpreted children), the position adopts the
   * one held instance of the same component whose origin corresponds, forwarding the new props;
   * without one it creates a retained instance. Any other position renders in place and is
   * reported reset when the run re-runs.
   *
   * An instance that read changed `children` once, untracked (`forwardedProps`: a render-prop
   * child it called in its body), is not adopted: it would keep showing what the superseded run's
   * children built, whose reads refuse KST_INTERPRETER_EVALUATION_INVALID once that run retires. The position creates a new
   * instance; an update's commit drops and reports the predecessor. A revert re-adopts as before.
   */
  const claimLibrary = (
    component: unknown,
    props: object,
    site: ReturnType<RelaxedInterpreterInstance["hostCallSite"]>,
    run: HotRun,
    occurrence: RelaxedSourceOccurrence | null | undefined,
    frame: ObservationFrame | undefined,
  ): unknown => {
    const name =
      site.callNode !== null && Element.is(site.callNode)
        ? Element.tag(site.callNode)
        : "component";
    const origin = originOf(site, occurrence);
    const module = site.modulePath === null ? undefined : placementModules.get(site.modulePath);
    const single =
      origin !== null &&
      module !== undefined &&
      site.callNode !== null &&
      `${site.modulePath}#${lexicalOwnerOf(site)}` === run.record.declaration &&
      singletonComponentSites(module).has(site.callNode.id) &&
      !run.libraries.some(
        (library) => library.claimant === run && (library.claimOrigin ?? library.origin) === origin,
      );
    if (!single) {
      restart(run, { name, primitive: "library-component" });
      return web.createComponent(component, props);
    }
    const update = phase ?? provisionalPhase;
    // A revert, and a run outside an update, read the running revision's origins. During an
    // update only its re-runs adopt: an unaffected run's remount is an ordinary mount.
    const priorOrigin =
      update !== undefined && !update.runs.includes(run)
        ? undefined
        : update === undefined || update.kind === "reverting"
          ? origin
          : update.pairs?.get(origin);
    // A claim of a run that is gone does not block adoption: inside an adopted instance's children
    // (a dialog's content) the re-run claims before the superseded computation releases.
    const candidates =
      priorOrigin === undefined
        ? []
        : [...new Set([...(run.previousLibraries ?? []), ...run.libraries])].filter(
            (library) =>
              !library.disposed &&
              unclaimed(library) &&
              library.component === component &&
              library.origin === priorOrigin &&
              !(update?.kind === "reverting" && library.attempt === update),
          );
    let library: LibraryInstance;
    if (candidates.length === 1 && (update?.kind === "reverting" || candidates[0]!.adopts(props))) {
      library = candidates[0]!;
      if (update?.kind === "applying" && library.before?.attempt !== update)
        library.before = { attempt: update, props: library.props() };
      library.forward(props);
      library.retarget(web.getOwner());
      runsByOwner.set(library.root, run);
      if (library.frame !== undefined && frame !== undefined) tracker!.adopt(library.frame, frame);
    } else {
      // A held instance claimed after its update settled has no commit left to drop it.
      if (candidates.length === 1 && update === undefined) disposeLibrary(candidates[0]!, true);
      library = retainLibrary(
        component,
        props,
        origin,
        name,
        run,
        update?.kind === "applying" ? update : undefined,
        frame,
      );
    }
    const claim = {};
    library.claimant = run;
    library.pool = run;
    library.claim = claim;
    library.heldBy = undefined;
    if (update === undefined || update.kind === "reverting") {
      library.origin = origin;
      library.claimOrigin = undefined;
    } else {
      library.claimOrigin = origin;
    }
    if (!run.libraries.includes(library)) run.libraries.push(library);
    web.onCleanup(() => releaseLibrary(library, claim));
    return library.value;
  };

  /**
   * Whether `record` lives only inside a library instance that no run renders, that a component
   * `removed` names created, and that the update's end drops (`dropping`, the commit's
   * `planLibraries`): it is disposed with that instance. The walk crosses each detached library
   * root to the run that renders that instance.
   */
  const leavesWithLibrary = (
    record: HotRecord,
    removed: ReadonlySet<string>,
    dropping: ReadonlySet<LibraryInstance>,
  ): boolean => {
    let owner = record.createdUnder;
    while (owner !== null) {
      const library = libraryRoots.get(owner);
      if (library === undefined) {
        owner = owner._parent ?? null;
        continue;
      }
      if (unclaimed(library))
        return dropping.has(library) && removed.has(library.pool.record.declaration);
      owner = (library.claimant!.owner as OwnerLink | undefined) ?? null;
    }
    return false;
  };

  /**
   * What an update's commit or revert does with each held instance, given `target`, the site an
   * origin of the running revision has in the revision that now runs.
   * - Held by a live run since an earlier update: it keeps waiting there.
   * - Unmounted while this update stayed provisional (a preview the user keeps interacting with),
   *   or during it in a run it did not re-run: an ordinary unmount the update deferred. Disposed,
   *   not reported.
   * - A re-run of this update lists it, the target has its site, and that run has not rendered the
   *   site with another instance: moved to that run to wait for a later claim, as a branch that
   *   renders after async data does. One whose run's record is held (`held`) waits with it.
   * - Otherwise disposed, and reported unless this update created it.
   *
   * An instance whose claiming run is gone counts as held (`unclaimed`), as for adoption: one
   * rendered inside a retained instance (a provider's children) keeps that claim while the
   * enclosing instance lives.
   *
   * `owing`: a displaced update's revert, whose re-runs the next update makes. An instance of the
   * running revision whose run is gone stays unclaimed for those re-runs.
   */
  const planLibraries = (
    attempt: UpdatePhase,
    reruns: readonly HotRun[],
    target: (origin: string) => string | undefined,
    held: ReadonlySet<HotRecord> = new Set(),
    owing = false,
  ) => {
    const keep: (readonly [LibraryInstance, HotRun])[] = [];
    const drop: LibraryInstance[] = [];
    const resets: ClientInterpreterStateReset[] = [];
    const waiting = new Set([...held].flatMap((record) => record.committedLibraries));
    for (const library of retainedLibraries) {
      if (!unclaimed(library)) continue;
      if (library.heldBy === attempt && !library.heldInPhase) {
        drop.push(library);
        continue;
      }
      if (library.pool.alive) {
        if (library.heldBy === attempt && !attempt.runs.includes(library.pool)) drop.push(library);
        continue;
      }
      const created = library.attempt === attempt;
      const site = created ? undefined : target(library.origin);
      // A held record keeps it: it waits with it.
      if (site !== undefined && (held.has(library.pool.record) || waiting.has(library))) continue;
      // The re-runs are owed (`displace`): the update that makes them adopts or settles it.
      if (site !== undefined && owing) continue;
      const successor =
        site === undefined
          ? undefined
          : reruns.find((run) => run.alive && run.previousLibraries?.includes(library));
      if (
        successor !== undefined &&
        !successor.libraries.some(
          (other) => other.claimant === successor && (other.claimOrigin ?? other.origin) === site,
        )
      ) {
        keep.push([library, successor]);
        continue;
      }
      drop.push(library);
      if (created) continue;
      // After the unretained library components the same result reports.
      const restarted = library.pool.record.committedRestarted.filter(
        (entry) => entry.primitive === "library-component",
      ).length;
      resets.push(
        stateReset(
          library.pool.record.declaration,
          "library-component",
          restarted + library.pool.libraries.indexOf(library),
          library.name,
          false,
        ),
      );
    }
    return { keep, drop, resets };
  };

  /**
   * What an update's commit does with each previous child its re-runs did not match, given
   * `target`, the site an origin of the running revision has in the revision that now runs. A
   * singleton child whose site the target keeps, in a live re-run that has not rendered the site
   * with another instance, is held in the run's record for a later render. Others are dropped and
   * reported. A held child's primitives, installed components and children without a successor
   * origin are reported now, since its claim creates them afresh.
   */
  const planChildren = (
    attempt: UpdatePhase,
    target: (origin: string) => string | undefined,
    runs: readonly HotRun[] = attempt.runs,
  ) => {
    const holds = (child: HotRecord): boolean => holdable(child, target);
    const hold = new Map<HotRecord, HotRecord[]>();
    const resets: ClientInterpreterStateReset[] = [];
    // A live record a re-run holds is also visited by the loop over live holders: report it once.
    const visited = new Set<HotRecord>();
    const lost = (record: HotRecord): void => {
      if (visited.has(record)) return;
      visited.add(record);
      record.committed.forEach((state, at) => {
        if (
          state.value === undefined ||
          (state.origin !== null && target(state.origin) !== undefined)
        )
          return;
        resets.push(
          stateReset(
            record.declaration,
            state.primitive,
            kindIndex(record.committed, at),
            state.binding,
            false,
          ),
        );
      });
      restartResets(record, record.committedRestarted, resets);
      for (const child of [...record.committedChildren, ...record.held]) {
        if (holds(child)) lost(child);
        else dropped(child, resets);
      }
    };
    // Newest first: a record's last run of the update decides, not an earlier one it replaced.
    for (const run of [...runs].reverse()) {
      if (hold.has(run.record)) continue;
      const kept: HotRecord[] = [];
      for (const child of run.previousChildren ?? []) {
        if (attempt.matched.has(child)) continue;
        // A keyed row waits only for a proved successor list with the same selector that has not
        // read its `each` yet (async data); any other successor drops it, reported.
        const site = holds(child)
          ? child.row === undefined
            ? target(child.origin!)
            : target(child.row.forOrigin)
          : undefined;
        if (
          run.alive &&
          site !== undefined &&
          (child.row === undefined
            ? !run.children.some((other) => other.origin === site)
            : run.lists.get(site) === child.row.select && !run.listed.has(site))
        ) {
          kept.push(child);
          lost(child);
        } else {
          dropped(child, resets);
        }
      }
      hold.set(run.record, kept);
    }
    // Children held since an earlier update, in records this update did not re-run.
    for (const records of liveRecords.values()) {
      for (const record of records) {
        if (hold.has(record) || record.held.length === 0) continue;
        const kept: HotRecord[] = [];
        for (const child of record.held) {
          if (holds(child)) {
            kept.push(child);
            lost(child);
          } else {
            dropped(child, resets);
          }
        }
        hold.set(record, kept);
      }
    }
    return { hold, resets };
  };

  /** Every record held once `plan` settles, with the records held below them. Read before `settleChildren`. */
  const heldAfter = (
    plan: ReturnType<typeof planChildren>,
    target: (origin: string) => string | undefined,
  ): Set<HotRecord> => {
    const into = new Set<HotRecord>();
    const visit = (record: HotRecord): void => {
      if (into.has(record)) return;
      into.add(record);
      for (const child of [...record.committedChildren, ...record.held]) {
        if (holdable(child, target)) visit(child);
      }
    };
    for (const kept of plan.hold.values()) for (const record of kept) visit(record);
    return into;
  };

  /**
   * Hold `plan`'s children, with the origins of the revision that now runs. Held records are not
   * live, so the commit's origin advance does not reach them: primitives and children without a
   * successor origin are forgotten here, reported by `planChildren`.
   */
  const settleChildren = (
    plan: ReturnType<typeof planChildren>,
    target: (origin: string) => string | undefined,
  ): void => {
    // Live records were advanced by the commit (a child still mounted under a held library instance).
    const advanced = new Set<HotRecord>(
      [...liveRecords.values()].flatMap((records) => [...records]),
    );
    const advance = (record: HotRecord): void => {
      if (advanced.has(record)) return;
      advanced.add(record);
      record.origin = record.origin === null ? null : (target(record.origin) ?? null);
      if (record.row !== undefined)
        record.row.forOrigin = target(record.row.forOrigin) ?? record.row.forOrigin;
      for (const { row } of record.committedRows)
        row.forOrigin = target(row.forOrigin) ?? row.forOrigin;
      record.committed = record.committed.map((state) => {
        if (state.cleared) return state;
        const origin = state.origin === null ? undefined : target(state.origin);
        return origin === undefined
          ? { ...state, origin: null, value: undefined, cleared: true }
          : { ...state, origin };
      });
      record.current = record.committed;
      // Reported by `planChildren`; a claim creates them afresh.
      record.committedRestarted = [];
      record.currentRestarted = [];
      const kept = (child: HotRecord) => holdable(child, target);
      record.committedChildren = record.committedChildren.filter(kept);
      record.held = record.held.filter(kept);
      for (const child of [...record.committedChildren, ...record.held]) advance(child);
    };
    for (const [record, kept] of plan.hold) {
      for (const child of kept) advance(child);
      record.held = kept;
    }
  };

  /** Every record held in a live record: its library instances wait with it. */
  const heldBelowLive = (): Set<HotRecord> =>
    heldRecords(
      [...liveRecords.values()].flatMap((records) => [...records].flatMap((record) => record.held)),
    );

  /**
   * Attachment hooks: tell the registry the tokens of every held instance and of its `For` rows,
   * so attachment environments wait for their claim, and learn of a drop (the registry's
   * CONTINUITY). Run when holds settle: an update's commit or revert, a list pass releasing held
   * rows, a re-render with fresh state, a holder unmounting.
   */
  const syncHeld = (): void => {
    if (attachments === undefined) return;
    const tokens = new Set<object>();
    for (const record of heldBelowLive()) {
      if (record.token !== undefined) tokens.add(record.token);
      for (const entry of record.committedRows) tokens.add(entry.token);
    }
    if (tokens.size > 0 || attachments.registry.holding) attachments.registry.hold(tokens);
  };
  let heldSync = false;
  /** {@link syncHeld} at the next microtask, once however many holders unmount meanwhile. */
  const scheduleHeldSync = (): void => {
    if (attachments === undefined || heldSync || !attachments.registry.holding) return;
    heldSync = true;
    queueMicrotask(() => {
      heldSync = false;
      if (phase === undefined) syncHeld();
    });
  };

  const settleLibraries = (plan: ReturnType<typeof planLibraries>): void => {
    for (const [library, run] of plan.keep) {
      if (!unclaimed(library) || library.disposed) continue;
      library.pool = run;
      if (!run.libraries.includes(library)) run.libraries.push(library);
    }
    for (const library of plan.drop) if (unclaimed(library)) disposeLibrary(library, true);
  };

  let slotResolvers: ReadonlyMap<string, (slot: string) => unknown> = new Map();
  /**
   * The cross-host cells of the running revision's rows; an update swaps in its target's. The
   * environment always reads through this, since the interpreter fixes its environment at
   * instantiation and a record without rows (a blank application) may gain them in place.
   * Instantiation and `update` refuse rows without a resolver (KST_PROGRAM_CROSS_HOST_RESOLVER_MISSING `resolver-missing`).
   */
  let crossHostResolver = input.resolveCrossHost;
  const requireCrossHostResolver = (view: NfRecordView, resolver: unknown): void => {
    const first = view.partition.crossHostLinks?.[0];
    if (first !== undefined && resolver === undefined)
      throw crossHostAbort("resolver-missing", first);
  };
  const environmentSlots = new Set(input.view.partition.environment.map((slot) => slot.localSlot));
  const exposed = new WeakMap<object, AnyFn>();
  /** Host functions of interpreted closures: the record's own components render in place. */
  const interpreted = new WeakMap<object, Closure>();
  /** Installed application values the instance resolved, by the program binding that imports them. */
  const installedNames = new WeakMap<object, string>();

  /** The entry a host function renders as: an exposed module-level component closure. */
  const componentEntry = (value: unknown): string | undefined => {
    const closure = typeof value === "function" ? interpreted.get(value) : undefined;
    const declared = closure === undefined ? undefined : instance?.declarationOf(closure);
    return declared?.component === true
      ? `${declared.modulePath}#${declared.localName}`
      : undefined;
  };

  /** Refusals `refused` reported: one a host's call refused is reported again by no entry it leaves. */
  const refusedOnce = new WeakSet<object>();
  const refused = (refusal: unknown): void => {
    if (typeof refusal === "object" && refusal !== null) {
      if (refusedOnce.has(refusal)) return;
      refusedOnce.add(refusal);
    }
    try {
      input.onRefused?.(refusal);
    } catch {
      /* reporting never changes the refusal */
    }
  };

  /**
   * One callback entry into `closure`; `run` binds the closures it creates to
   * a component run, and `receiver` is the `this` host code called it with. A
   * closure of a run an update retired refuses its caller (KST_INTERPRETER_EVALUATION_INVALID
   * `superseded-run`) without entering: the instance keeps running.
   */
  const invokeClosure = (
    closure: Closure,
    args: readonly unknown[],
    run?: RelaxedRunLifetime,
    receiver?: unknown,
  ): unknown => {
    if (probing) throw PROBE_REFUSED;
    if (disposed)
      throw claim(
        new InterpError("KST_INTERPRETER_EVALUATION_INVALID", "interpreter instance is retired"),
      );
    const refusal = instance!.supersededRefusal(closure);
    if (refusal !== undefined) {
      // In the owner walk a refusal is a disposal throw like any other: the walk completes.
      if (disposing) {
        disposalThrows.push(refusal);
        return undefined;
      }
      refused(refusal);
      throw claim(refusal);
    }
    return enterWith(
      "callback",
      (frame) =>
        instance!.invokeCallable(closure, args, frame, "external-callback", run, receiver).value,
    );
  };

  /**
   * A class's minted constructor entry: `invokeClosure`'s checks, then `[[Construct]]` with
   * `new.target` (the native `TypeError` without one). Kept apart from `invokeClosure`, whose
   * host stack per nested entry bounds component nesting.
   */
  const constructClosure = (
    closure: Closure,
    args: readonly unknown[],
    newTarget: unknown,
  ): unknown => {
    if (probing) throw PROBE_REFUSED;
    if (disposed)
      throw claim(
        new InterpError("KST_INTERPRETER_EVALUATION_INVALID", "interpreter instance is retired"),
      );
    const refusal = instance!.supersededRefusal(closure);
    if (refusal !== undefined) {
      // As `invokeClosure`: host cleanup code may construct during the owner walk.
      if (disposing) {
        disposalThrows.push(refusal);
        return undefined;
      }
      refused(refusal);
      throw claim(refusal);
    }
    return enterWith(
      "callback",
      (frame) =>
        instance!.invokeCallable(
          closure,
          args,
          frame,
          "external-callback",
          undefined,
          undefined,
          newTarget,
        ).value,
    );
  };

  /**
   * Every other component position (installed application code, and library
   * components such as `Dynamic`, `Show` or `Loading`, which may render
   * installed code) renders in place. An installed component is not placed by
   * a site link (`_$at`), so it starts a native root of its own: its stable
   * hosts and hoisted children key under that root, never under the
   * application owner's chain. The run that renders it records it, so a
   * re-run reports it restarted. A library component (an installed library's
   * host binding, {@link LIBRARY_COMPONENTS}) is retained across runs where its
   * site allows ({@link claimLibrary}).
   *
   * The record's own closures render in place. One a `const name = () => …`
   * declaration owns renders through the update indirection as that
   * declaration; one no declaration owns is counted live, so an update that
   * replaces it while it still renders reverts.
   */
  const isolate = (
    component: unknown,
    props: unknown,
    render: () => unknown,
    occurrence?: RelaxedSourceOccurrence | null,
  ): unknown => {
    const closure = typeof component === "function" ? interpreted.get(component) : undefined;
    if (closure !== undefined) {
      const declared = instance?.declarationOf(closure);
      // Runtime tracking: a declared component's instance claims its use; any other use is current
      // on this owner while it renders (`page-observation.ts`).
      const frame = tracker?.useFrame(occurrence);
      if (declared?.component === false) {
        claiming = frame;
        using = occurrence;
        return hotInstance(
          `${declared.modulePath}#${declared.localName}`,
          (run) =>
            web.createComponent(
              (componentProps: unknown) => invokeClosure(closure, [componentProps], run),
              props,
            ),
          undefined,
        );
      }
      if (declared === undefined) {
        anonymousLive.set(closure, (anonymousLive.get(closure) ?? 0) + 1);
        web.onCleanup(() => {
          const count = (anonymousLive.get(closure) ?? 1) - 1;
          if (count === 0) anonymousLive.delete(closure);
          else anonymousLive.set(closure, count);
        });
        return frame === undefined ? render() : tracker!.withFrame(frame, render);
      }
      claiming = frame;
      using = occurrence;
      try {
        return render();
      } finally {
        claiming = undefined;
        using = undefined;
      }
    }
    const site = instance!.hostCallSite();
    // The run whose subtree evaluates the position: a computation another run's body pulls (a
    // retained library's children re-read) belongs to its own run, not to the one on the stack.
    const run = ownerRun() ?? runs[runs.length - 1];
    const installed = typeof component === "function" ? installedNames.get(component) : undefined;
    if (installed !== undefined && run !== undefined)
      restart(run, { name: installed, primitive: "installed-component" });
    const frame = tracker?.useFrame(occurrence);
    const place = (): unknown => {
      const projected =
        input.projectComponentProps === undefined
          ? props
          : input.projectComponentProps(props, site);
      if (
        installed === undefined &&
        run !== undefined &&
        typeof component === "function" &&
        LIBRARY_COMPONENTS.has(component)
      ) {
        return claimLibrary(component, projected as object, site, run, occurrence, frame);
      }
      const listed =
        run !== undefined && web.For !== undefined && component === web.For
          ? keyedListProps(projected as object, site, run, occurrence)
          : undefined;
      if (listed !== undefined) return web.createComponent(component, listed);
      return input.projectComponentProps === undefined
        ? render()
        : web.createComponent(component, projected);
    };
    // A compiled component's `ClientRef` mounts as this written use's own (`mountWrittenUse`).
    const use = typeof component === "function" ? () => mountWrittenUse(component, place) : place;
    return frame === undefined ? place() : tracker!.withFrame(frame, use);
  };
  const environment: InstanceEnvironment = {
    resolveEnvironment(slot) {
      if (!environmentSlots.has(slot)) {
        throw clientInterpreterAbort(
          clientInterpreterRenderDiagnostic(
            "adapter-invariant",
            `unknown environment slot ${slot}`,
          ),
          `unknown environment slot ${slot}`,
        );
      }
      const value = (slotResolvers.get(slot) ?? input.resolveEnvironment)(slot);
      return value;
    },
    resolveExternal(slot) {
      const value = input.resolveExternal(slot);
      if (typeof value === "function") installedNames.set(value, slot.from.localName);
      return value;
    },
    resolveCrossHost: (localSlot: string) => crossHostGuard(crossHostResolver!(localSlot)),
    exposeClosure(closure, _frame, form) {
      const existing = exposed.get(closure);
      if (existing !== undefined) return existing;
      // A module-level component renders through the update indirection.
      const declared = instance?.declarationOf(closure);
      // Any other closure receives its caller's `this` (`handler.call(node, e)`), used when the
      // function that runs binds one; method shorthand forwards it and is not constructible. A
      // class's minted constructor is a constructible `function` that also forwards `new.target`.
      const host =
        form === "constructor"
          ? function mintedConstructor(...args: unknown[]): unknown {
              return constructClosure(closure, args, new.target);
            }
          : declared?.component === true
            ? (...args: unknown[]): unknown =>
                hotInstance(
                  `${declared.modulePath}#${declared.localName}`,
                  (run) => invokeClosure(closure, args, run),
                  undefined,
                )
            : {
                callable(this: unknown, ...args: unknown[]): unknown {
                  return invokeClosure(closure, args, undefined, this);
                },
              }.callable;
      exposed.set(closure, host);
      interpreted.set(host, closure);
      return host;
    },
    importCallable(callable) {
      return callable;
    },
    ...(input.registrations === undefined ? {} : { registrations: input.registrations }),
  };

  // Compiled modules register their delegated events once, at module load.
  if (delegated.size > 0) web.delegateEvents([...delegated]);

  const activationDeadline = performance.now() + profile.activationResources.deadlineMs;
  let activationTimedOut = false;
  const table = relaxedAmbientTable(profile.id, "client");
  if (table === undefined) {
    const diagnostic = clientInterpreterRenderDiagnostic(
      "adapter-invariant",
      `no client ambient table for ${profile.id}`,
    );
    tracker?.dispose();
    return { ok: false, failure: { diagnostic, cause: undefined } };
  }
  const activationMeter = new FuelMeter(profile.activationResources.fuel);
  let activationAllocation = 0;
  const activationAlloc = allocationHook(profile.activationResources, (used) => {
    activationAllocation = used;
  });
  const activationCancelled = (): boolean => {
    if (performance.now() > activationDeadline) activationTimedOut = true;
    return activationTimedOut;
  };
  const activation: InterpreterActivation = {
    environment,
    meter: activationMeter,
    alloc: activationAlloc,
    cancelled: activationCancelled,
    enter: (run) => enterWith("read", run),
    ...(input.ownPromise === undefined ? {} : { ownPromise: input.ownPromise }),
    // With `onRefused`, a retired body's continuation is reported; its async call's rejection is
    // handled here so it never surfaces unhandled, while an `await` of it still receives the refusal.
    ...(input.onRefused === undefined
      ? {}
      : {
          continuationRefused: (refusal: Error, promise: Promise<unknown>) => {
            promise.then(undefined, () => undefined);
            refused(refusal);
          },
        }),
    // Module initialization runs in one frame on the activation budget. An
    // entry a host call makes during it (`Array.from(xs, cb)`) reuses that
    // frame and reaches the instance being built.
    initialize: (run, early) => {
      instance = early;
      const frame: InvocationFrame = Object.freeze({
        instanceId: identity.activationId,
        requestId: `${identity.activationId}:initialization`,
        capabilities: Object.freeze({}),
        meter: activationMeter,
        alloc: activationAlloc,
        nowMs: Date.now(),
        cancelled: activationCancelled,
      });
      initializationFrame = frame;
      try {
        return run(frame);
      } finally {
        initializationFrame = undefined;
      }
    },
    jsx: projection.host,
    ambient: readRelaxedAmbientHostValues(table, globalThis),
    invokeHost: (callable, args, invoke, site) => {
      if (callable === web.createSignal)
        return trackedPrimitive("createSignal", args, invoke, site);
      if (callable === web.createStore) return trackedPrimitive("createStore", args, invoke, site);
      return input.invokeHost === undefined
        ? invoke()
        : input.invokeHost(callable, args, invoke, site, componentRunScope, componentEntry);
    },
    ...(input.maxEntryDepth === undefined ? {} : { maxEntryDepth: input.maxEntryDepth }),
    // Component uses resolve their origins by occurrence (`originOf`), whether or not tracking is on.
    occurrences: true,
  };

  try {
    if (web.sharedConfig.hydrating === true) throw hydrationAbort();
    requireCrossHostResolver(input.view, input.resolveCrossHost);
    instance = (input.instantiate ?? instantiateSharedInterpreter)(input.execution, {
      ...activation,
      hostRegistry: input.hostRegistry,
    });
  } catch (error) {
    const cause = deadlineAbort(
      error,
      activationTimedOut,
      profile.activationResources.deadlineMs,
      "initialization",
    );
    tracker?.dispose();
    return {
      ok: false,
      failure: {
        diagnostic: clientInterpreterStopDiagnostic(
          "startup-failed",
          identity,
          cause,
          input.hostDiagnostic,
        ),
        cause,
      },
    };
  }
  input.onUsage?.({
    phase: "initialization",
    fuel: activationMeter.used,
    allocation: activationAllocation,
  });
  for (const run of moduleRuns.values()) closeRun(run);
  moduleRuns = undefined;
  const live = instance;
  let viewed: { readonly entryId: string; readonly declaration: string } | undefined;
  /** Views other than the single one, by instance key; `parent` holds the entry instance. */
  const views = new Map<
    object,
    {
      readonly entryId: string;
      readonly value: unknown;
      readonly dispose: () => void;
      readonly parent: HotParent;
    }
  >();
  let deferUpdate = false;
  let pendingUpdate: { commit(): void; abort(): void; displace(): () => boolean } | undefined;
  /**
   * The re-runs a displaced update left owed (`displace`): the declarations its attempt re-ran,
   * whose runs went with it. The next update or refresh that applies re-runs them with its own
   * and settles the displaced attempt's observation records with its own.
   */
  let owed:
    | { readonly refs: readonly InterpreterDeclarationRef[]; readonly attempt: UpdatePhase }
    | undefined;
  let lastUpdate: ClientInterpreterUpdateResult | undefined;
  /** The running revision's qualified execution and record view; a refresh re-applies them. */
  let runningRevision: {
    readonly execution: QualifiedSharedNfExecution;
    readonly view: NfRecordView;
  } = {
    execution: input.execution,
    view: input.view,
  };
  /**
   * The record view whose entries the interpreter serves: an update moves it at apply and a revert
   * restores it, before the commit advances `runningRevision`. A view rendered while an applied
   * update is uncommitted (a deferred reveal re-running an ESM placement) resolves the target's entries.
   */
  let appliedView: NfRecordView = input.view;

  /** Bump the version of every rendered component among `refs`: its live instances re-run. */
  const rerun = (refs: readonly InterpreterDeclarationRef[]): void => {
    // A native reveal can request rollback while its slot computation is active.
    // Platform version writes run outside that authored owner, on the same native runtime.
    web.runWithOwner(null, () => {
      for (const ref of refs) {
        const version = versions.get(`${ref.modulePath}#${ref.localName}`);
        // The updater reads the pending value: a re-run still waiting on an async read holds the
        // last bump uncommitted, and a bump over the committed value would repeat it, unchanged.
        if (version !== undefined) version[1]((n) => n + 1);
      }
      web.flush();
    });
  };

  /** One re-evaluation frame on a fresh activation budget, as module initialization has. */
  const reevaluate = <T>(run: (frame: InvocationFrame) => T): T => {
    const resources = profile.activationResources;
    const deadline = performance.now() + resources.deadlineMs;
    let timedOut = false;
    const frame: InvocationFrame = Object.freeze({
      instanceId: identity.activationId,
      requestId: `${identity.activationId}:update:${++requestSeq}`,
      capabilities: Object.freeze({}),
      meter: new FuelMeter(resources.fuel),
      alloc: allocationHook(resources),
      nowMs: Date.now(),
      cancelled: () => {
        if (performance.now() > deadline) timedOut = true;
        return timedOut;
      },
    });
    initializationFrame = frame;
    try {
      return run(frame);
    } catch (error) {
      throw deadlineAbort(error, timedOut, resources.deadlineMs, "update re-evaluation");
    } finally {
      initializationFrame = undefined;
    }
  };

  const causeCode = (cause: unknown): string | null =>
    runtimeErrorOrigin(cause)?.code ??
    (isClientInterpreterAbort(cause)
      ? codeOf(cause)
      : (input.hostDiagnostic?.(cause)?.code ?? null));

  const refusedUpdate = (
    diagnostic: ClientInterpreterUpdateDiagnostic,
  ): ClientInterpreterUpdateResult =>
    (lastUpdate = Object.freeze({
      ok: false as const,
      revisionId: identity.revisionId,
      diagnostics: Object.freeze([diagnostic]),
    }));

  const inactive = (): boolean =>
    (input.multipleViews !== true && viewed === undefined) ||
    disposing ||
    disposed ||
    stopped !== undefined;

  /**
   * `update`'s refusals that precede any state work, in its order. `probeInstance`: also the
   * interpreter's in-place check, whose refusals do not depend on the update's options.
   */
  /** The in-place probe's plan, reused by the `update` that follows it for the same execution. */
  let probedPlan:
    | {
        readonly execution: ClientInterpreterInstanceUpdate["execution"];
        readonly plan: SharedInstanceUpdatePlan;
      }
    | undefined;
  const updateRefusal = (
    target: Pick<ClientInterpreterInstanceUpdate, "execution" | "view" | "addedEntriesDefined">,
    revisionId: string,
    probeInstance: boolean,
  ): ClientInterpreterUpdateDiagnostic | undefined => {
    if (phase !== undefined)
      return clientInterpreterUpdateRefusal("update-in-progress", revisionId);
    if (inactive())
      return clientInterpreterUpdateRefusal("instance-inactive", identity.activationId);
    // An open prepared update's own views unmount when it aborts; the running revision's stay.
    const prepared = probeInstance && pendingUpdate !== undefined;
    for (const { entryId, mount } of [...views.values()]
      .map((view) => ({ entryId: view.entryId, mount: view.parent.mount }))
      .concat(viewed === undefined ? [] : [{ entryId: viewed.entryId, mount: undefined }])) {
      if (prepared && !runningRevision.view.entries.some((entry) => entry.entryId === entryId))
        continue;
      // A route-level view (a Router's page, a Frame island) of an entry the target drops (its
      // component renamed): a Router the update re-runs mounts the target's page, whose slot is
      // already defined, in its place. One the re-runs leave mounted reverts the update with this
      // refusal (`applyUpdate`). A release's re-runs leave that page mounted, so a release mounts
      // the target fresh.
      if (mount === "route" && target.addedEntriesDefined === true) continue;
      if (!target.view.entries.some((entry) => entry.entryId === entryId))
        return clientInterpreterUpdateUnsupported("entry-removed", entryId);
    }
    if (!probeInstance) return undefined;
    if (prepared) {
      const verdict = probeSharedInstanceUpdate(live, target.execution);
      return verdict.ok
        ? undefined
        : clientInterpreterUpdateUnsupported(verdict.reason, verdict.detail);
    }
    const planning = planSharedInstanceUpdate(live, target.execution);
    if (!planning.ok) return clientInterpreterUpdateUnsupported(planning.reason, planning.detail);
    probedPlan = { execution: target.execution, plan: planning.plan };
    return undefined;
  };

  const update = (target: ClientInterpreterInstanceUpdate): ClientInterpreterUpdateResult => {
    const refusal = updateRefusal(target, target.revisionId, false);
    if (refusal !== undefined) return refusedUpdate(refusal);
    // `applyUpdate` swaps in the target's resolver; a target without one keeps the running one.
    requireCrossHostResolver(target.view, target.resolveCrossHost ?? crossHostResolver);
    const resetDeclarations: InterpreterDeclarationRef[] = [];
    // The proved pairs, running origin to target origin: verified once for the whole update.
    const forward =
      sourceOrigins === undefined ||
      target.sourceOrigins === undefined ||
      target.stateCorrespondence === undefined
        ? undefined
        : new Map<string, string>(
            verifyInterpreterStateCorrespondenceV1(
              target.stateCorrespondence,
              sourceOrigins,
              target.sourceOrigins,
            ).pairs.map((pair) => [pair.previous, pair.next]),
          );
    if (sourceOrigins !== target.sourceOrigins) {
      const resetKeys = new Set<string>();
      const discontinuous = (record: HotRecord): boolean =>
        record.committed.some(
          (state) =>
            state.value !== undefined && (state.origin === null || !forward?.has(state.origin)),
        ) ||
        record.committedChildren.some(
          (child) =>
            child.origin === null ||
            (!child.origin.startsWith("entry:") && !forward?.has(child.origin)),
        );
      for (const [key, records] of liveRecords)
        if ([...records].some(discontinuous)) resetKeys.add(key);
      for (const [key, record] of moduleRecords) if (discontinuous(record)) resetKeys.add(key);
      for (const owned of target.view.partition.owned)
        if (
          resetKeys.has(`${owned.modulePath}#${owned.localName}`) ||
          [...resetKeys].some(
            (key) =>
              key.startsWith(`${owned.modulePath}#`) &&
              key
                .slice(owned.modulePath.length + 1)
                .split(",")
                .includes(owned.localName),
          )
        ) {
          resetDeclarations.push({ modulePath: owned.modulePath, localName: owned.localName });
        }
    }
    resetDeclarations.push(...(target.reevaluate ?? []));
    const plan = probedPlan?.execution === target.execution ? probedPlan.plan : undefined;
    probedPlan = undefined;
    const prepared = prepareSharedInstanceUpdate(
      live,
      target.execution,
      { resetDeclarations },
      plan,
    );
    if (!prepared.ok)
      return refusedUpdate(clientInterpreterUpdateUnsupported(prepared.reason, prepared.detail));
    return (lastUpdate = applyUpdate(prepared.update, target, true, forward));
  };

  /**
   * Re-evaluate the declarations reading `externals` against the running
   * revision: the application re-ran the module scope that owns
   * them, so each is a new value. Runs the update machinery with an unchanged
   * target; `lastUpdate` keeps the last revision update.
   */
  const refresh = (
    externals: readonly InterpreterDeclarationRef[],
    rerunRefs: readonly InterpreterDeclarationRef[] = [],
    environment = false,
  ): ClientInterpreterUpdateResult => {
    const refused = (
      diagnostic: ClientInterpreterUpdateDiagnostic,
    ): ClientInterpreterUpdateResult =>
      Object.freeze({
        ok: false as const,
        revisionId: identity.revisionId,
        diagnostics: Object.freeze([diagnostic]),
      });
    if (phase !== undefined)
      return refused(clientInterpreterUpdateRefusal("update-in-progress", identity.revisionId));
    if (inactive())
      return refused(clientInterpreterUpdateRefusal("instance-inactive", identity.activationId));
    const target = runningRevision;
    const prepared = prepareSharedInstanceUpdate(live, target.execution, {
      changedExternals: externals,
      ...(environment
        ? { changedAmbientRows: readRelaxedAmbientEnvironment(table, globalThis) }
        : {}),
    });
    if (!prepared.ok)
      return refused(clientInterpreterUpdateUnsupported(prepared.reason, prepared.detail));
    return applyUpdate(
      prepared.update,
      { ...target, revisionId: identity.revisionId, rerun: rerunRefs },
      false,
      undefined,
    );
  };

  /**
   * `reports`: the result becomes `lastUpdate` (a revision update, not a refresh). Only such an
   * update reports the rows a list released or a revert dropped since the last one (`lateResets`),
   * once, when it lands: an update applied at once in its result, as it commits or reverts; a
   * deferred one in `lastUpdate` as its transaction commits (its returned result, which a preview
   * also returns, omits them). A refused, thrown, aborted or reverted deferred attempt leaves them.
   * `forward`: the verified state pairs, running origin to target origin, when the target has a
   * proof.
   */
  const applyUpdate = (
    prepare: RelaxedInstanceUpdate,
    target: Omit<ClientInterpreterInstanceUpdate, "resolveEnvironment"> &
      Partial<Pick<ClientInterpreterInstanceUpdate, "resolveEnvironment">>,
    reports: boolean,
    forward: ReadonlyMap<string, string> | undefined,
  ): ClientInterpreterUpdateResult => {
    const { diff } = prepare;
    const forced =
      owed === undefined ? (target.rerun ?? []) : [...(target.rerun ?? []), ...owed.refs];
    const deferred = deferUpdate;
    const late = reports && !deferred ? [...lateResets] : [];
    const takeLate = (): void => {
      if (late.length === 0) return;
      const kept = lateResets.filter((reset) => !late.includes(reset));
      lateResets.length = 0;
      lateResets.push(...kept);
    };
    // Keys are read again in this attempt.
    pairingEpoch++;
    const affected = new Set(
      [...diff.changed, ...diff.affected, ...forced].map(
        (ref) => `${ref.modulePath}#${ref.localName}`,
      ),
    );
    // A refresh or preview must be reversible. A release may reset unpaired state on its re-runs.
    if (!reports || target.preview === true) {
      const checked = new Set<HotRecord>();
      const ambiguous = (record: HotRecord): boolean => {
        if (checked.has(record)) return false;
        checked.add(record);
        return (
          record.committed.some((state) => state.value !== undefined && state.origin === null) ||
          record.committedChildren.some(
            (child) =>
              (child.origin === null &&
                (child.committed.length > 0 || child.committedChildren.length > 0)) ||
              ambiguous(child),
          )
        );
      };
      const impacted = [...affected].flatMap((key) => [
        ...(liveRecords.get(key) ?? []),
        ...(moduleRecords.has(key) ? [moduleRecords.get(key)!] : []),
      ]);
      if (impacted.some(ambiguous))
        return refusedUpdate(
          clientInterpreterUpdateRefusal(
            "state-origin-ambiguous",
            "retained source occurrence cannot support transactional rollback",
          ),
        );
    }
    const running = identity;
    const previousOrigins = sourceOrigins;
    const previousPlacementModules = placementModules;
    const previousAttachmentUnits = attachmentUnits;
    const nextAttachmentUnits =
      attachments === undefined ? undefined : (target.observation?.units ?? attachmentUnits);
    if (nextAttachmentUnits !== undefined && nextAttachmentUnits !== attachmentUnits)
      indexOccurrenceUnits(nextAttachmentUnits);
    const nextPlacementModules = new Map(
      target.view.modules.map((module) => [module.path, module]),
    );
    const nextOrigins = target.sourceOrigins;
    const nextSourceOrigins =
      nextOrigins === undefined ? sourceOrigins : retainedInterpreterSourceOriginsV1(nextOrigins);
    const nextSourcePairs =
      forward === undefined
        ? previousOrigins === nextSourceOrigins && nextSourceOrigins !== undefined
          ? new Map(nextSourceOrigins.origins.map((origin) => [origin.originId, origin.originId]))
          : undefined
        : new Map([...forward].map(([previous, next]) => [next, previous]));

    // The target's environment rows resolve through its binding; the running
    // resolvers keep serving slots only they have, for values already handed out.
    // A refresh (no target resolver) keeps the running resolvers.
    const runningResolvers = slotResolvers;
    const targetResolve = target.resolveEnvironment;
    const runningCrossHost = crossHostResolver;

    const attempt: UpdatePhase = {
      kind: "applying",
      ran: new Set(),
      resets: [],
      failure: undefined,
      reset: undefined,
      runs: [],
      matched: new Set(),
      attempted: [],
      superseded: [],
      pairs: nextSourcePairs,
    };
    phase = attempt;
    // From here the attempt re-runs, or reverts by re-running: the owed re-runs are its own.
    const displaced = owed?.attempt;
    owed = undefined;
    if (displaced !== undefined) tracker?.carry(displaced, attempt);
    if (tracker !== undefined && target.observation !== undefined) {
      tracker.begin(
        attempt,
        observationSitesOf(target.observation.units),
        target.observation.source,
      );
    }
    let rebound = false;
    const disposeAffectedRuns = (): void => {
      for (const key of affected)
        for (const record of [...(liveRecords.get(key) ?? [])]) record.disposeRun?.();
    };
    /** A view of an entry only the target publishes, mounted while the attempt was applied. */
    const targetOnly = (view: { readonly entryId: string }): boolean =>
      !runningRevision.view.entries.some((entry) => entry.entryId === view.entryId);
    /** Unmount the target-only views: none can run under the running record. */
    const unmountTargetOnly = (): void => {
      for (const [key, view] of [...views]) {
        if (!targetOnly(view)) continue;
        views.delete(key);
        view.dispose();
      }
    };
    /**
     * Dispose attempted owners before restoring bindings, then rebuild the running owners. A
     * target-only view unmounts before the revert re-runs anything. `keepViews` (a displaced
     * revert) ends only its runs instead: the update that takes the owed re-runs renders it afresh
     * in place (the running record lacks its entry's declaration, so that update's diff has it
     * changed), and a placement holding it (a Router's page) shows it live again.
     */
    const abandon = (restoreOwners: () => void = () => undefined, keepViews = false): void => {
      target.onRevert?.();
      if (!keepViews) unmountTargetOnly();
      else
        for (const view of views.values()) {
          if (!targetOnly(view)) continue;
          for (const record of view.parent.children) forgetRuns(record);
        }
      if (rebound) disposeAffectedRuns();
      slotResolvers = runningResolvers;
      crossHostResolver = runningCrossHost;
      sourceOrigins = previousOrigins;
      placementModules = previousPlacementModules;
      attachmentUnits = previousAttachmentUnits;
      sourcePairs =
        sourceOrigins === undefined
          ? undefined
          : new Map(sourceOrigins.origins.map((origin) => [origin.originId, origin.originId]));
      appliedView = runningRevision.view;
      if (rebound) prepare.revert(restoreOwners);
      else {
        prepare.revert();
        restoreOwners();
      }
    };
    // Reverted, not superseded: closures and continuations of these runs whose code the running
    // revision still runs (shared module code the attempt's components called) keep running.
    const retireAttemptedRuns = (): void => {
      for (const lifetime of attempt.attempted) lifetime.revert();
    };
    // A held library instance waits for a later claim only while the target has a site for it.
    // Without a proof the pairs are the identity, the same in both directions.
    const targetSites: ReadonlyMap<string, string> = forward ?? nextSourcePairs ?? new Map();
    const targetSite = (origin: string): string | undefined => targetSites.get(origin);
    /**
     * After a revert's re-runs, the running revision's children they did not match: one whose site
     * the re-run has not rendered yet (a list or branch waiting for async data) waits for a later
     * claim, as a commit holds it; the others are dropped. Returns the resets.
     */
    const revertChildren = (reruns: readonly HotRun[]): ClientInterpreterStateReset[] => {
      const same = (origin: string): string => origin;
      const plan = planChildren(attempt, same, reruns);
      settleChildren(plan, same);
      return plan.resets;
    };
    /**
     * After a revert's re-runs: the running revision's held instances wait in them again. One the
     * attempt created in a run it did not re-run keeps rendering; its origin returns to the running
     * revision's.
     */
    const revertLibraries = (
      reruns: readonly HotRun[],
      owing = false,
    ): ReturnType<typeof planLibraries> => {
      for (const run of reruns)
        run.record.held = run.record.held.filter((child) => !attempt.matched.has(child));
      const plan = planLibraries(attempt, reruns, (origin) => origin, heldBelowLive(), owing);
      settleLibraries(plan);
      forgetGoneRestarts(attempt);
      for (const library of retainedLibraries) {
        if (library.attempt === attempt)
          library.origin = attempt.pairs?.get(library.origin) ?? library.origin;
        library.claimOrigin = undefined;
        if (library.before?.attempt !== attempt) continue;
        // No re-run of the running revision forwards its props: the instance reads the ones it
        // had, until the update that takes the re-runs adopts it.
        if (owing) library.forward(library.before.props);
        library.before = undefined;
      }
      return plan;
    };
    try {
      disposeAffectedRuns();
      sourceOrigins = nextSourceOrigins;
      sourcePairs = nextSourcePairs;
      placementModules = nextPlacementModules;
      attachmentUnits = nextAttachmentUnits;
      if (targetResolve !== undefined) {
        const targetSlots = target.view.partition.environment.map((slot) => slot.localSlot);
        const addedSlots = targetSlots.filter((slot) => !environmentSlots.has(slot));
        const addedEvents = delegatedEventsOf(target.view, web.DelegatedEvents).filter(
          (name) => !delegated.has(name),
        );
        for (const slot of addedSlots) environmentSlots.add(slot);
        const targetResolvers = new Map(runningResolvers);
        for (const slot of targetSlots) targetResolvers.set(slot, targetResolve);
        slotResolvers = targetResolvers;
        for (const name of addedEvents) delegated.add(name);
        if (addedEvents.length > 0) web.delegateEvents(addedEvents);
      }
      // Cross-host rows read their cells through the target's rows from the first re-evaluation on.
      if (target.resolveCrossHost !== undefined) crossHostResolver = target.resolveCrossHost;
      // Changed module declarations first: each re-evaluated declaration's
      // state primitives match its previous evaluation's.
      moduleRuns = new Map();
      for (const { modulePath, declaration } of diff.reevaluated) {
        const key = `${modulePath}#${declaration}`;
        let record = moduleRecords.get(key);
        if (record === undefined) {
          record = newRecord(key, undefined);
          moduleRecords.set(key, record);
        }
        moduleRuns.set(key, openRun(record));
      }
      try {
        // The target's closures bind to a revision lifetime a revert retires.
        prepare.apply(reevaluate, live.runLifetime());
        rebound = true;
        appliedView = target.view;
      } catch (error) {
        attempt.failure ??= { declaration: null, cause: error };
      } finally {
        for (const run of moduleRuns.values()) closeRun(run);
        moduleRuns = undefined;
      }
      // Changed components, and those reading a changed value: every live instance re-runs in place.
      const rerunRefs = [...diff.changed, ...diff.affected, ...forced];
      if (rebound) rerun(rerunRefs);
      if (attempt.failure === undefined && target.addedEntriesDefined === true) {
        // A route-level view of a dropped entry that `updateRefusal` let through is still mounted:
        // its Router kept it (the new page renders pending) or none re-ran it (a Frame island).
        // The target cannot run in place after all, as the refusal would have answered.
        for (const view of views.values()) {
          if (
            view.parent.mount !== "route" ||
            target.view.entries.some((entry) => entry.entryId === view.entryId)
          )
            continue;
          attempt.failure = {
            declaration: null,
            cause: undefined,
            unsupported: clientInterpreterUpdateUnsupported("entry-removed", view.entryId),
          };
          break;
        }
      }
      // The commit's plans for held children and library instances; neither changes anything.
      let plans:
        | {
            readonly children: ReturnType<typeof planChildren>;
            readonly libraries: ReturnType<typeof planLibraries>;
          }
        | undefined;
      if (attempt.failure === undefined) {
        const children = planChildren(attempt, targetSite);
        plans = {
          children,
          libraries: planLibraries(
            attempt,
            attempt.runs,
            targetSite,
            heldAfter(children, targetSite),
          ),
        };
        const dropping = new Set(plans.libraries.drop);
        const removed = new Set(diff.removed.map((ref) => `${ref.modulePath}#${ref.localName}`));
        removedLive: for (const key of removed) {
          // An instance inside a held library instance of a removed component that the update's
          // end drops (a section a library page body renders, its page unmounted by the re-runs)
          // goes with it; one a kept run still holds would keep running unshown.
          for (const record of liveRecords.get(key) ?? []) {
            if (leavesWithLibrary(record, removed, dropping)) continue;
            attempt.failure = {
              declaration: key,
              cause: undefined,
              reason: "removed-component-live",
            };
            break removedLive;
          }
        }
      }
      if (attempt.failure === undefined) {
        for (const replaced of prepare.replaced) {
          if (
            typeof replaced.value === "object" &&
            replaced.value !== null &&
            anonymousLive.has(replaced.value)
          ) {
            attempt.failure = {
              declaration: `${replaced.modulePath}#${replaced.localName}`,
              cause: undefined,
              reason: "replaced-component-live",
            };
            break;
          }
        }
      }
      if (attempt.failure === undefined) {
        const previousUpdate = lastUpdate;
        let settled = false;
        /** Set before a deferred transaction can commit; an immediate commit does not read it. */
        let result: ClientInterpreterUpdateResult | undefined;
        const commit = (): void => {
          if (settled) return;
          settled = true;
          provisionalPhase = undefined;
          takeLate();
          if (
            reports &&
            deferred &&
            lateResets.length > 0 &&
            result?.ok === true &&
            lastUpdate === result
          ) {
            lastUpdate = Object.freeze({
              ...result,
              resets: Object.freeze([...lateResets.splice(0), ...result.resets]),
            });
          }
          prepare.commit();
          for (const record of attempt.ran) promote(record);
          // Unchanged instances did not rerun, so their retained ledger still names
          // the previous admitted source. Advance only exact proved occurrences on
          // the same actual records, after commit; abort must retain saved origins.
          const forwardOrigins: ReadonlyMap<string, string> = forward ?? new Map();
          const advance = (origin: string | null): string | null =>
            origin === null ? null : (forwardOrigins.get(origin) ?? origin);
          const advanceState = (states: readonly StateRecord[]): readonly StateRecord[] =>
            states.map((state) => {
              const origin = advance(state.origin);
              return origin === state.origin ? state : { ...state, origin };
            });
          const retained = new Set(
            [...liveRecords.values()]
              .flatMap((records) => [...records])
              .concat([...moduleRecords.values()]),
          );
          const advancedRows = new Set<HostRow>();
          for (const record of retained) {
            record.origin = advance(record.origin);
            if (record.row !== undefined) record.row.forOrigin = advance(record.row.forOrigin)!;
            for (const entry of record.committedRows) {
              if (advancedRows.has(entry)) continue;
              advancedRows.add(entry);
              entry.row.forOrigin = advance(entry.row.forOrigin)!;
            }
            const same = record.current === record.committed;
            record.committed = advanceState(record.committed);
            record.current = same ? record.committed : advanceState(record.current);
          }
          const children = planChildren(attempt, targetSite);
          const held = heldAfter(children, targetSite);
          settleChildren(children, targetSite);
          settleLibraries(planLibraries(attempt, attempt.runs, targetSite, held));
          forgetGoneRestarts(attempt);
          for (const library of retainedLibraries) {
            library.origin =
              library.claimOrigin ?? forwardOrigins.get(library.origin) ?? library.origin;
            library.claimOrigin = undefined;
            if (library.before?.attempt === attempt) library.before = undefined;
          }
          for (const lifetime of attempt.superseded) lifetime.retire();
          identity = Object.freeze({
            activationId: running.activationId,
            revisionId: target.revisionId,
          });
          runningRevision = { execution: target.execution, view: target.view };
          tracker?.commit(attempt);
          syncHeld();
        };
        /**
         * Revert the provisional attempt. `owe` (`displace`): without the re-runs of the running
         * revision's instances, which stay owed; the result makes them when no update took them.
         */
        const revert = (owe: boolean): (() => boolean) => {
          if (settled) return () => false;
          settled = true;
          provisionalPhase = undefined;
          phase = attempt;
          attempt.kind = "reverting";
          pairingEpoch++;
          attempt.matched.clear();
          const revertRuns = attempt.runs.length;
          const revertingRelease = reports && target.preview !== true;
          if (revertingRelease) {
            lastUpdate = previousUpdate;
            attempt.resets.length = 0;
          }
          // The host boundary's reset renders the view again, so that attempt re-runs at once.
          const owing = owe && rebound && attempt.reset === undefined;
          /** The owed re-runs, and what an abort settles after its own. */
          const pay = (): void => {
            phase = attempt;
            pairingEpoch++;
            sourcePairs =
              sourceOrigins === undefined
                ? undefined
                : new Map(
                    sourceOrigins.origins.map((origin) => [origin.originId, origin.originId]),
                  );
            const from = attempt.runs.length;
            try {
              // No update renders the kept views: they unmount as an abort's do.
              unmountTargetOnly();
              rerun(rerunRefs);
              lateResets.push(...revertChildren(attempt.runs.slice(from)));
              revertLibraries(attempt.runs.slice(from));
            } finally {
              phase = undefined;
              sourcePairs = undefined;
              tracker?.reverted(attempt);
              syncHeld();
            }
          };
          // Set once the attempt's runs are gone with nothing re-run in their place.
          let owes = false;
          try {
            abandon(
              owing
                ? undefined
                : () => {
                    if (rebound) rerun(rerunRefs);
                    if (attempt.reset !== undefined) {
                      attempt.reset();
                      web.flush();
                    }
                  },
              owing,
            );
            owes = owing;
            // An abort has no result: what the revert drops is reported by the next update that lands.
            if (revertingRelease) lateResets.push(...attempt.resets);
            lateResets.push(...revertChildren(attempt.runs.slice(revertRuns)));
            revertLibraries(attempt.runs.slice(revertRuns), owing);
          } catch (error) {
            // Nothing follows a failed revert: the running revision re-runs now, as in an abort.
            try {
              if (owes) {
                owes = false;
                pay();
              } else if (owing) unmountTargetOnly();
            } catch {
              // The first failure is the one reported.
            }
            throw error;
          } finally {
            retireAttemptedRuns();
            phase = undefined;
            sourcePairs = undefined;
            // An owing attempt's observation records settle with the update that takes its re-runs.
            if (!owes) tracker?.reverted(attempt);
            syncHeld();
          }
          if (!owes) return () => false;
          const mine = { refs: rerunRefs, attempt };
          owed = mine;
          return () => {
            if (owed !== mine) return false;
            owed = undefined;
            pay();
            return true;
          };
        };
        const abort = (): void => void revert(false);
        const displace = (): (() => boolean) => revert(true);
        // Held children and library instances the commit drops, reported now: a deferred commit settles them again then.
        // Set with the removed check above, which ran: no failure was recorded before it.
        const { children: childPlan, libraries: libraryPlan } = plans!;
        if (deferUpdate) {
          pendingUpdate = { commit, abort, displace };
          provisionalPhase = attempt;
        } else commit();
        // Previous component instances no new instance matched and none holds: their state is dropped.
        const resets = [...late, ...attempt.resets, ...childPlan.resets, ...libraryPlan.resets];
        result = Object.freeze({
          ok: true as const,
          revisionId: target.revisionId,
          changed: diff.changed,
          removed: diff.removed,
          affected: diff.affected,
          resets: Object.freeze(resets),
        });
        return result;
      }

      // Revert: every changed declaration returns to the running revision and
      // the affected instances re-run with its bodies.
      const failure = attempt.failure;
      attempt.kind = "reverting";
      pairingEpoch++;
      // What the running revision's instances lose when the revert re-runs them.
      attempt.resets.length = 0;
      attempt.matched.clear();
      const revertRuns = attempt.runs.length;
      abandon(() => {
        rerun(rerunRefs);
        if (attempt.reset !== undefined) {
          // The host boundary caught the attempt: render the view again, matching the entry instance.
          viewRoot.previousChildren = viewRoot.children;
          viewRoot.children = [];
          attempt.reset();
          web.flush();
        }
      });
      retireAttemptedRuns();
      // Reverted component runs promoted their own records in closeRun. Module bindings
      // were restored without re-evaluation and retain their previous committed state.
      takeLate();
      const resets = [...late, ...attempt.resets];
      resets.push(...revertChildren(attempt.runs.slice(revertRuns)));
      resets.push(...revertLibraries(attempt.runs.slice(revertRuns)).resets);
      // After the attempt's library instances are disposed: their removals settle with it.
      tracker?.reverted(attempt);
      syncHeld();
      const reason: ClientInterpreterUpdateFailureReason =
        failure.reason ?? (rebound ? "component-failed" : "rebind-failed");
      return Object.freeze({
        ok: false as const,
        revisionId: running.revisionId,
        diagnostics: Object.freeze([
          failure.unsupported ??
            // The update guard stopped the re-run: the target needs a fresh instance, as a refusal.
            (isUpdateGuardAbort(failure.cause)
              ? clientInterpreterUpdateUnsupported("module-state-written", failure.cause.detail)
              : updateFailureDiagnostic(reason, {
                  activationId: running.activationId,
                  programRevisionId: running.revisionId,
                  targetRevisionId: target.revisionId,
                  declaration: failure.declaration,
                  causeCode: causeCode(failure.cause),
                })),
        ]),
        ...(failure.cause === undefined ? {} : { cause: failure.cause }),
        resets: Object.freeze(resets),
      });
    } catch (error) {
      // A fault outside the attempt's own failure paths: never leave the
      // target half-applied. Revert what is not committed and stop the instance.
      phase = undefined;
      sourcePairs = undefined;
      abandon();
      tracker?.reverted(attempt);
      fail(isClientInterpreterAbort(error) ? "aborted" : "uncaught-error", error);
      throw error;
    } finally {
      phase = undefined;
      sourcePairs = undefined;
    }
  };

  /** Run `run` deferred: its attempt stays provisional until the transaction commits or aborts. */
  const prepared = (run: () => ClientInterpreterUpdateResult): ClientInterpreterPreparedUpdate => {
    if (pendingUpdate !== undefined)
      throw clientInterpreterAbort(
        clientInterpreterRenderDiagnostic("adapter-invariant", "update already prepared"),
        "update already prepared",
      );
    deferUpdate = true;
    let result: ClientInterpreterUpdateResult;
    try {
      result = run();
    } finally {
      deferUpdate = false;
    }
    // `run` set it: the narrowing above does not see the write.
    const transaction = pendingUpdate as
      | { commit(): void; abort(): void; displace(): () => boolean }
      | undefined;
    let closed = false;
    const finish = <T>(operation: () => T): T | undefined => {
      if (closed) return undefined;
      closed = true;
      pendingUpdate = undefined;
      return operation();
    };
    return Object.freeze({
      result,
      commit: () => finish(() => transaction?.commit()),
      abort: () => finish(() => transaction?.abort()),
      displace: () => finish(() => transaction?.displace()) ?? (() => false),
    });
  };

  /** `own` receives the root disposer of a view that is not the single view. */
  const renderView = (
    entryId: string,
    props: object,
    parent: HotParent,
    single: boolean,
    own?: (dispose: () => void) => void,
  ): unknown => {
    const entry = appliedView.entries.find((candidate) => candidate.entryId === entryId);
    if (entry === undefined) {
      throw clientInterpreterAbort(
        clientInterpreterRenderDiagnostic("entry-missing", entryId),
        `the client projection publishes no entry ${entryId}`,
      );
    }
    const declaration = `${entry.target.modulePath}#${entry.target.localName}`;
    parent.entryDeclaration = declaration;
    if (single) viewed = { entryId, declaration };
    const Component = (componentProps: object): unknown =>
      hotInstance(
        declaration,
        (run) =>
          enterWith(
            "component",
            (frame) => live.invoke(entryId, [componentProps], frame, run).value,
          ),
        parent,
      );
    return web.createRoot((disposeOwner) => {
      if (single) disposeRoot = disposeOwner;
      else {
        renderRoots.add(disposeOwner);
        own?.(disposeOwner);
      }
      // The root's own cleanup runs after its children: the walk is complete.
      if (single) web.onCleanup(finishDisposal);
      else web.onCleanup(() => renderRoots.delete(disposeOwner));
      // The application's view root sits inside its own tree, so it hands a
      // component error on like a component boundary: an ESM `Errored` around an interpreted
      // entry takes it. Any other instance's root is a system boundary: what reaches it fails
      // the instance (`component-error-handoff.ts`).
      const application = input.onComponentError !== undefined;
      let viewRecord: KernelBoundary | undefined;
      const view = web.createErrorBoundary(
        () => {
          const record = kernelBoundaryOf(web.boundaryKey, web.getOwner());
          if (application) viewRecord ??= markAutomaticErrorBoundary(record);
          else markSystemErrorBoundary(record);
          // DOM the view's render makes is not a stable host of the compiled slot whose pass is
          // open: a later pass of that slot that keeps the view (`handle.view`) claims none of it
          // and would sweep it off the page. The interpreter keeps the view's nodes across updates
          // itself. The opt-out ends at a compiled body the view renders, which retains its own
          // hosts. Without the served library's opt-out (a plain Solid namespace) it renders as is.
          const render = () => web.createComponent(Component, props);
          return web.withoutHostRetention === undefined
            ? render()
            : web.withoutHostRetention(render);
        },
        (error, reset) => {
          const cause = error();
          if (phase?.kind === "applying") {
            // The update attempt failed; it reverts and resets this boundary.
            phase.failure ??= { declaration: null, cause };
            phase.reset = reset;
            return undefined;
          }
          fail(isClientInterpreterAbort(cause) ? "aborted" : "uncaught-error", cause);
          return undefined;
        },
        application ? { passThrough: (cause: unknown) => handsOff(viewRecord, cause) } : undefined,
      );
      // Solid prepends children and disposes them first to last, so this
      // newest child's cleanup runs before any interpreted cleanup, whichever
      // owner started the walk.
      if (single) web.createRoot(() => web.onCleanup(beginDisposal));
      return view;
    });
  };

  return {
    ok: true,
    instance: {
      read(modulePath, localName) {
        return enterWith("read", (frame) => live.readBinding(modulePath, localName, frame).value);
      },
      render(entryId, props, instanceKey, mount) {
        const existing = views.get(instanceKey);
        if (existing !== undefined) {
          if (existing.entryId !== entryId)
            throw clientInterpreterAbort(
              clientInterpreterRenderDiagnostic(
                "adapter-invariant",
                "native instance changed its interpreted entry",
              ),
              "interpreted entry instance mismatch",
            );
          return existing.value;
        }
        if (input.multipleViews !== true)
          throw clientInterpreterAbort(
            clientInterpreterRenderDiagnostic("adapter-invariant", "multiple view supplier absent"),
            "multiple view supplier absent",
          );
        let dispose: () => void = () => undefined;
        const parent: HotParent = {
          children: [],
          previousChildren: undefined,
          ...(mount === undefined ? {} : { mount }),
        };
        const value = renderView(entryId, props, parent, false, (root) => {
          dispose = root;
        });
        const view = { entryId, value, dispose, parent };
        views.set(instanceKey, view);
        // The caller's owner bounds this view: its disposal forgets the key, so placements that
        // come and go (rows, re-shown branches) do not accumulate entries.
        web.onCleanup(() => {
          if (views.get(instanceKey) === view) views.delete(instanceKey);
        });
        return value;
      },
      rereadContexts,
      resetView(instanceKey) {
        const view = views.get(instanceKey);
        if (view === undefined) return;
        for (const record of view.parent.children) dropped(record, phase?.resets ?? lateResets);
      },
      beginUpdate(target) {
        return prepared(() => update(target));
      },
      updateRefusal(target) {
        return updateRefusal(target, identity.revisionId, true);
      },
      beginRefresh(input) {
        return prepared(() =>
          refresh(input.externals ?? [], input.rerun, input.environment === true),
        );
      },
      observeSource(source) {
        tracker?.rebase(source);
      },
      view(entryId, props = {}) {
        if (viewed !== undefined || disposing || disposed) {
          throw clientInterpreterAbort(
            clientInterpreterRenderDiagnostic(
              "adapter-invariant",
              "view() called twice or after disposal",
            ),
            "a client interpreter instance renders one view",
          );
        }
        return renderView(entryId, props, viewRoot, true);
      },
      update,
      refresh,
      get revisionId() {
        return identity.revisionId;
      },
      get lastUpdate() {
        return lastUpdate;
      },
      entries,
      templates: projection.templates,
      get disposed() {
        return disposed;
      },
      dispose,
    },
  };
}

// ── In-place update records ──────────────────────────────────────────────────

/** One state primitive a run created. */
interface StateRecord {
  readonly primitive: ClientInterpreterStatePrimitive;
  readonly binding: string | null;
  readonly origin: string | null;
  readonly carried: boolean;
  /** The returned pair; undefined for a function form, which re-derives and is never carried. */
  readonly value: unknown;
  /** Forgotten at a commit that held its record without a successor origin; already reported. */
  readonly cleared?: true;
}

/** One proved keyed list: its key selector and its last `each`; counts are read when a pairing asks. */
interface KeyedList {
  readonly select: readonly string[];
  each: unknown;
  /** Advanced by each read of `each`: the list's keys are read again. */
  pass: number;
  counts:
    | { readonly epoch: number; readonly counts: ReadonlyMap<unknown, number> | null }
    | undefined;
}

/** Thrown by an authored entry reached while the adapter reads row keys; the read yields no key. */
const PROBE_REFUSED = Symbol("karst.keyed-row.probe-refused");

/** A row key the adapter could not read without running authored code. */
const NO_ROW_KEY = Symbol("karst.keyed-row.no-key");

/** Keys compare as `For` compares them (SameValueZero). */
const sameKey = (a: unknown, b: unknown): boolean => a === b || (a !== a && b !== b);

/** What a proved keyed list records on the owner of each row it creates. */
interface RowFrame {
  /** The run whose declaration renders the list. */
  readonly run: HotRun;
  readonly forNode: string;
  readonly forOrigin: string;
  readonly select: string;
  readonly list: KeyedList;
  /** The row value the list handed the callback (through its row accessor for a `keyed` function). */
  readonly value: () => unknown;
}

/** A component instance's keyed row: its list's origin and key selector, and its row value. */
interface RowIdentity {
  /** Under the running revision; a commit advances it. */
  forOrigin: string;
  readonly select: string;
  readonly list: KeyedList;
  readonly value: () => unknown;
  /** The key read in one pairing epoch and pass of its list. */
  memo: { readonly epoch: number; readonly pass: number; readonly key: unknown } | undefined;
}

/**
 * Whether `child` may be held for a later render under `target`, the revision that now runs: a
 * single site, or a keyed row whose list, that the target keeps, can render its key again.
 */
function holdable(child: HotRecord, target: (origin: string) => string | undefined): boolean {
  return (
    child.origin !== null &&
    target(child.origin) !== undefined &&
    (child.singleton || (child.row !== undefined && target(child.row.forOrigin) !== undefined))
  );
}

/** A `For` row host a run registered: its row identity and its attachment continuity token. */
interface HostRow {
  readonly row: RowIdentity;
  readonly token: object;
}
const NO_ROWS: readonly HostRow[] = Object.freeze([]);

/** One component instance, or one module declaration, and its last runs. */
interface HotRecord {
  /** `modulePath#localName` of the component, or `modulePath#names` of the module declaration. */
  readonly declaration: string;
  /** The Solid owner a component instance was created under (`leavesWithLibrary`); else null. */
  createdUnder: OwnerLink | null;
  origin: string | null;
  /** Its source cannot repeat within one parent run; source matching is still required. */
  singleton: boolean;
  /** A keyed row's identity: its source repeats per row, so it pairs by key (`rowOf`). */
  row: RowIdentity | undefined;
  readonly reused: boolean;
  /** Whether a run (its own, or a matched predecessor's) exists to match against. */
  ran: boolean;
  /** The last run the instance kept: an update's run until the update commits. */
  committed: readonly StateRecord[];
  committedChildren: readonly HotRecord[];
  /**
   * Installed application components the kept run rendered as tags (by program local name), and
   * library components it rendered without retaining them (by authored tag).
   */
  committedRestarted: readonly Restart[];
  /** Library instances the kept run retains: rendered, or held for a later claim. */
  committedLibraries: readonly LibraryInstance[];
  /**
   * Children an update's re-run did not render although the revision that runs keeps their site:
   * held for a later render of that site, as a branch that renders after async data does.
   */
  held: HotRecord[];
  current: readonly StateRecord[];
  currentChildren: readonly HotRecord[];
  currentRestarted: readonly Restart[];
  currentLibraries: readonly LibraryInstance[];
  /** Current run subtree, disposed before its bindings are replaced. */
  disposeRun: (() => void) | undefined;
  /**
   * Attachment hooks: the continuity token its runs' hosts carry, minted at the first one and
   * inherited by a successor instance the adapter paired with it.
   */
  token: object | undefined;
  /** Attachment hooks: the `For` row hosts of the kept run, which the next run's rows pair with. */
  committedRows: readonly HostRow[];
  currentRows: readonly HostRow[];
  /** The instance across in-place updates: a successor paired with a predecessor shares it. */
  readonly lineage: Lineage;
  /** Re-run the instance in place, its state kept (`rereadContexts`). */
  reread?: () => void;
}

/** One component instance across in-place updates (`HotRecord.lineage`). */
interface Lineage {
  readonly declaration: string;
}

/** Dispose `record`'s run and forget its runs: its next run renders afresh, matching nothing. */
function forgetRuns(record: HotRecord): void {
  record.disposeRun?.();
  record.ran = false;
  record.committed = record.current = [];
  record.committedChildren = record.currentChildren = [];
  record.committedRestarted = record.currentRestarted = [];
  record.committedLibraries = record.currentLibraries = [];
  record.committedRows = record.currentRows = NO_ROWS;
  record.held = [];
}

/** A position that creates component instances in order. */
interface HotParent {
  entryDeclaration?: string;
  /** How a view's entry instance was mounted (`ClientInterpreterInstance.render`). */
  mount?: InstanceMountV1;
  children: HotRecord[];
  previousChildren: readonly HotRecord[] | undefined;
}

interface HotRun extends HotParent {
  readonly record: HotRecord;
  readonly previous: readonly StateRecord[] | undefined;
  readonly created: StateRecord[];
  readonly restarted: Restart[];
  /** The kept run's library instances: the candidates this run's library sites may adopt. */
  readonly previousLibraries: readonly LibraryInstance[] | undefined;
  /** Library instances this run retains: claimed by it, or held until a later claim. */
  readonly libraries: LibraryInstance[];
  /** Every `For` this run rendered, by origin: its key selector when proved, else null. */
  readonly lists: Map<string, string | null>;
  /** The origins of the proved lists whose `each` this run's subtree has read (rendered their rows). */
  readonly listed: Set<string>;
  /** False once the run's subtree is disposed. */
  alive: boolean;
  /** A component run's root owner. */
  owner?: object;
  /** The run's host scope, made at its first host read (`componentRunScope`). */
  scope?: ClientComponentRunScope;
  /** Attachment hooks: its own component host registered (later ones are direct calls). */
  hosted: boolean;
  /** Attachment hooks: the kept run's `For` row hosts, the candidates its rows pair with. */
  readonly previousRows: readonly HostRow[] | undefined;
  /** Attachment hooks: the `For` row hosts this run registered (outside an update, the live ones). */
  readonly rows: HostRow[];
}

/** A component a run creates afresh on every run: its native state is never carried. */
interface Restart {
  readonly name: string;
  readonly primitive: "installed-component" | "library-component";
}

/**
 * One library component instance retained across runs. Its native owner is
 * a root detached from the claiming run's disposal, so a re-run that renders the same component at
 * the corresponding single source site adopts it, with its state and DOM, and forwards the new
 * props instead of creating it again.
 */
interface LibraryInstance {
  readonly component: unknown;
  /** Its source origin under the running revision; a commit advances it. */
  origin: string;
  /** The origin of a claim during an update, in the target revision; adopted by the commit. */
  claimOrigin: string | undefined;
  /** The authored tag, for its reset. */
  readonly name: string;
  /** What the component returned; a function is wrapped in a memo the root owns. */
  value: unknown;
  /** The detached root that owns the native instance. */
  readonly root: object;
  /** Runtime tracking: the use frame its output registers under; an adoption retargets it. */
  readonly frame: ObservationFrame | undefined;
  /** Make `props` the props the instance reads. */
  readonly forward: (props: object) => void;
  /** The props it reads now. */
  readonly props: () => object;
  /**
   * The props it read when a run of `attempt` adopted it. A displaced attempt forwards them again
   * (`displace`): no run of the running revision re-adopts the instance, and the attempt's own
   * props are retired with it.
   */
  before: { readonly attempt: UpdatePhase; readonly props: object } | undefined;
  /** Whether the instance can show `props`: false when it read changed `children` once (`forwardedProps`). */
  readonly adopts: (props: object) => boolean;
  /** Run the instance's scheduling and async reads through `owner`'s boundaries. */
  readonly retarget: (owner: object | null) => void;
  /** The run rendering it; undefined while held. */
  claimant: HotRun | undefined;
  /** The run whose retained instances include it. */
  pool: HotRun;
  /** The update attempt that created it: its revert disposes it, and neither reports it. */
  readonly attempt: UpdatePhase | undefined;
  /** The update during which its last claim ended. */
  heldBy: UpdatePhase | undefined;
  /** It ended while that update applied or reverted, not later while it stayed provisional. */
  heldInPhase: boolean;
  /** Distinguishes the current claim's cleanup from a stale one. */
  claim: object;
  disposed: boolean;
  readonly dispose: () => void;
}

/** The Solid owner field the parent walk follows (`@karst/solid-kernel` `Owner._parent`). */
interface OwnerLink {
  readonly _parent?: OwnerLink | null;
}

/** The `@karst/solid-kernel` owner and root fields a retained library root sets. */
interface RetainingOwner {
  _context: Record<PropertyKey, unknown>;
  readonly _root?: true;
  _parentComputed?: object | null;
}

/** Solid's computational parent of `owner`: a root reads through its own, as `child-owner.ts` does. */
function computationalParent(owner: RetainingOwner | null): object | null {
  if (owner === null) return null;
  return owner._root === true ? (owner._parentComputed ?? null) : owner;
}

const ABSENT_PROP = Symbol("karst.library-props.absent");

/**
 * A props object that reads through to the claiming site's current props. Each read subscribes to
 * one fact (a key's value source, a key's presence, the key list); `forward` re-runs only readers
 * of facts the new props resolve differently. Re-running every reader would recompute a
 * component's controllable state from a prop absent from both, closing an open Kobalte Dialog
 * (BUG-027; `child-owner.ts` `bumpChangedProps`). A write or delete lands on the current props, as on
 * stock Solid's props object; the next props do not carry it. Defining a property refuses.
 *
 * A function `ref` is served through one wrapper that records what the library applied it to; an
 * adoption whose new props carry another function `ref` calls it with that element, so the new
 * run's binding holds it as a fresh instance's would.
 *
 * `adopts` refuses props whose `children` differ when the instance read its children once, untracked.
 */
function forwardedProps(
  web: ClientSolidWeb,
  initial: object,
): {
  readonly view: object;
  readonly forward: (props: object) => void;
  readonly props: () => object;
  readonly adopts: (props: object) => boolean;
} {
  let current = initial;
  interface Fact {
    token: unknown;
    readonly probe: () => unknown;
    readonly read: () => unknown;
    readonly bump: () => void;
  }
  const values = new Map<PropertyKey, Fact>();
  const presence = new Map<PropertyKey, Fact>();
  let keys: Fact | undefined;
  const tokenOf = (props: object, key: PropertyKey): unknown => {
    const descriptor = Reflect.getOwnPropertyDescriptor(props, key);
    if (descriptor === undefined)
      return Reflect.has(props, key) ? Reflect.get(props, key) : ABSENT_PROP;
    return descriptor.get ?? descriptor.value;
  };
  const valueToken = (key: PropertyKey): unknown => tokenOf(current, key);
  const presenceToken = (key: PropertyKey): unknown => {
    const descriptor = Reflect.getOwnPropertyDescriptor(current, key);
    if (descriptor !== undefined) return descriptor.enumerable ?? true;
    return Reflect.has(current, key) ? "inherited" : ABSENT_PROP;
  };
  const same = (a: unknown, b: unknown): boolean =>
    !Array.isArray(a) || !Array.isArray(b)
      ? Object.is(a, b)
      : a.length === b.length && a.every((key, index) => key === b[index]);
  // `ownedWrite`: `forward` runs inside the claiming run. These signals are adapter bookkeeping.
  const fact = (probe: () => unknown): Fact => {
    const [read, write] = web.createSignal(0, { ownedWrite: true }) as [
      () => number,
      (next: (n: number) => number) => void,
    ];
    return { token: web.untrack(probe), probe, read, bump: () => write((n) => n + 1) };
  };
  const observe = (
    table: Map<PropertyKey, Fact>,
    key: PropertyKey,
    probe: (key: PropertyKey) => unknown,
  ): void => {
    let observed = table.get(key);
    if (observed === undefined) {
      observed = fact(() => probe(key));
      table.set(key, observed);
    }
    observed.read();
  };
  // A write re-runs no reader, as on a plain props object; the facts hold the written state, so
  // props that resolve `key` otherwise re-run a reader that saw it (`child-owner.ts` `retokenAfter`).
  const retokenAfter = (key: PropertyKey, landed: boolean): boolean => {
    if (!landed) return false;
    web.untrack(() => {
      for (const observed of [values.get(key), presence.get(key), keys])
        if (observed !== undefined) observed.token = observed.probe();
    });
    return true;
  };
  let applied: { readonly to: unknown } | undefined;
  // A library may keep the wrapper and apply it later, after an edit removed the `ref`.
  const ref = (element: unknown): unknown => {
    applied = { to: element };
    const target = Reflect.get(current, "ref", current);
    return typeof target === "function"
      ? (target as (element: unknown) => unknown)(element)
      : undefined;
  };
  /**
   * Whether the instance read its `children` (a render-prop function, or rendered content) while
   * rendering but outside a tracking scope (its body called a render prop once): no forwarded
   * change reaches what it built from them. An event handler reads with no owner.
   */
  let kept = false;
  const read = (key: PropertyKey): unknown => {
    if (key === "ref" && typeof Reflect.get(current, key, current) === "function") return ref;
    observe(values, key, valueToken);
    const value = Reflect.get(current, key, current);
    if (
      key === "children" &&
      (typeof value === "function" || (typeof value === "object" && value !== null)) &&
      web.getObserver() === null &&
      web.getOwner() !== null
    )
      kept = true;
    return value;
  };
  const view = new Proxy(Object.create(null) as object, {
    get: (_target, key) => read(key),
    has: (_target, key) => {
      observe(presence, key, presenceToken);
      return Reflect.has(current, key);
    },
    ownKeys: () => {
      keys ??= fact(() => Reflect.ownKeys(current));
      keys.read();
      return Reflect.ownKeys(current);
    },
    getOwnPropertyDescriptor: (_target, key) => {
      observe(presence, key, presenceToken);
      const descriptor = Reflect.getOwnPropertyDescriptor(current, key);
      return descriptor === undefined
        ? undefined
        : {
            configurable: true,
            enumerable: descriptor.enumerable ?? true,
            get: () => read(key),
            set: undefined,
          };
    },
    set: (_target, key, value) => retokenAfter(key, Reflect.set(current, key, value, current)),
    defineProperty: () => false,
    deleteProperty: (_target, key) => retokenAfter(key, Reflect.deleteProperty(current, key)),
    getPrototypeOf: () => Object.prototype,
  });
  const forward = (props: object): void => {
    if (props === current) return;
    const before = Reflect.get(current, "ref", current);
    current = props;
    const after = Reflect.get(props, "ref", props);
    if (applied !== undefined && typeof after === "function" && after !== before) {
      const element = applied.to;
      web.untrack(() => (after as (element: unknown) => unknown)(element));
    }
    web.untrack(() => {
      for (const observed of [
        ...values.values(),
        ...presence.values(),
        ...(keys === undefined ? [] : [keys]),
      ]) {
        const token = observed.probe();
        if (same(observed.token, token)) continue;
        observed.token = token;
        observed.bump();
      }
    });
  };
  const adopts = (props: object): boolean =>
    !kept || same(tokenOf(current, "children"), tokenOf(props, "children"));
  return { view, forward, props: () => current, adopts };
}

interface UpdatePhase {
  kind: "applying" | "reverting";
  /** Records that ran during the update; promoted when it settles. */
  readonly ran: Set<HotRecord>;
  readonly resets: ClientInterpreterStateReset[];
  failure:
    | {
        declaration: string | null;
        readonly cause: unknown;
        readonly reason?: ClientInterpreterUpdateFailureReason;
        /** The target cannot run in place after all: the reverted update answers this refusal. */
        readonly unsupported?: ClientInterpreterUpdateDiagnostic;
      }
    | undefined;
  /** The host boundary's reset, when the attempt's failure reached it. */
  reset: (() => void) | undefined;
  /** Component runs opened during the update: their unmatched previous children are reported. */
  readonly runs: HotRun[];
  /** Previous component instances a new instance matched. */
  readonly matched: Set<HotRecord>;
  /** Lifetimes of the attempt's runs: retired when it reverts. */
  readonly attempted: RelaxedRunLifetime[];
  /** Lifetimes of runs the attempt replaced or disposed: retired when it commits. */
  readonly superseded: RelaxedRunLifetime[];
  /** Target origin to running origin; read by library claims while the attempt is provisional. */
  readonly pairs: ReadonlyMap<string, string> | undefined;
}

// ── Interpreted record install ────────────

/** A served module namespace: the client library, or one installed host library. */
export type InterpretedLibraryNamespace = Readonly<Record<string, unknown>>;

/** The coded refusal interpreted installation throws (KST_EXECUTION_PROFILE_UNSUPPORTED, the ordinary admission shape). */
export function refuseInterpretedInstall(diagnostics: readonly unknown[]): never {
  throw Object.freeze({
    code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
    fault: "user",
    diagnostics,
    repair: { id: "choose-supported-execution-profile", params: { projection: "client" } },
  });
}

/** `emitNativeRouterQueryBindAssignment`'s refusal: a query source called before its correlation. */
const NATIVE_QUERY_SOURCE_REFUSAL = Object.freeze({
  code: "KST_QUERY_CAPABILITY_INVALID",
  fault: "system",
  message: "managed Router query capability refused: missing-capability",
  params: Object.freeze({ reason: "missing-capability" }),
  repairId: "report-system-fault",
});

/** One NF record installed in this host: the admitted view, its qualification and host values. */
export interface PreparedInterpreterInstance {
  /** The issuer's record id; never recomputed here. */
  readonly recordId: NfRecordId;
  readonly record: NfRecordV1;
  /** The admitted units by path; a module that mounts a program is a site-stamped copy. */
  readonly units: ReadonlyMap<string, DecodedNfUnitV1>;
  /** The served client library and its Solid web runtime. */
  readonly library: InterpretedLibraryNamespace;
  readonly web: ClientSolidWeb;
  /** Installed host library namespaces, by `installedLibraryId`. */
  readonly libraries: ReadonlyMap<string, InterpretedLibraryNamespace>;
  /** The host value of each `record.hostBindings` slot. */
  readonly values: Readonly<Record<string, unknown>>;
  readonly registry: SharedHostBindingRegistry;
  readonly execution: QualifiedSharedNfExecution;
  readonly view: NfRecordView;
  /** The record's relaxed profile, which bounds every entry. */
  readonly profile: RelaxedNfExecutionProfile;
  readonly sourceOrigins: InterpreterSourceOriginsV1 | undefined;
  /** This host's units by id: their host facts and preparation, for the successor's preparation. */
  readonly hostUnits: NfHostUnitStore<PreparedInterpretedUnitV1>;
}

/**
 * What the browser host keeps with a unit id (`NfHostUnitStore`): the unit as received, its
 * admitted (site-stamped) form under the mount bindings `mountKey` names, and its bound origins.
 */
export interface PreparedInterpretedUnitV1 {
  readonly decoded: DecodedNfUnitV1;
  readonly mountKey: string;
  readonly admitted: DecodedNfUnitV1;
  readonly origins: InterpreterUnitSourceOriginsV1 | undefined;
}

/**
 * Functions an admitted host binding supplies from an installed library other than the client
 * library: catalog and Kobalte components. Only these are retained across re-runs.
 * The client library's own components (`Show`, `Loading`, `For`) are
 * Solid control flow, and values created at run time (a `lazy` or `dynamic` result) read their
 * props once at creation, so neither is retained. Nor is a context provider, a library's or one
 * created at run time: it reads `value` once, so a retained one would serve its old value.
 */
const LIBRARY_COMPONENTS = new WeakSet<object>();
function markLibraryComponents(
  values: readonly unknown[],
  clientLibrary: InterpretedLibraryNamespace,
): void {
  const client = new Set(Object.values(clientLibrary));
  // A Solid context is its provider: a function carrying the context's symbol id (`createContext`).
  const provider = (value: object): boolean =>
    typeof (value as { readonly id?: unknown }).id === "symbol" && "defaultValue" in value;
  const mark = (value: unknown): void => {
    if (typeof value === "function" && !client.has(value) && !provider(value))
      LIBRARY_COMPONENTS.add(value);
  };
  // One level of members too: compound parts (`Dialog.Content`) and `import * as K` namespaces.
  const members = (value: object): void => {
    for (const key of Object.getOwnPropertyNames(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor !== undefined && "value" in descriptor) mark(descriptor.value);
    }
  };
  for (const value of values) {
    if (typeof value === "function") {
      if (client.has(value) || provider(value)) continue;
      mark(value);
      members(value);
    } else if (typeof value === "object" && value !== null) {
      members(value);
    }
  }
}

const PREPARED_INSTANCES = new WeakSet<PreparedInterpreterInstance>();
/** True for an instance this module prepared and qualified, never for a structurally equal copy. */
export function isPreparedInterpreterInstance(value: object): boolean {
  return PREPARED_INSTANCES.has(value as PreparedInterpreterInstance);
}

const mountSites = new WeakMap<NormNode, AuthoredSiteRef>();
/** The authored site of one admitted `<Program>` occurrence in application source, when it is one. */
export function interpretedMountSiteOf(node: NormNode | null): AuthoredSiteRef | undefined {
  return node === null ? undefined : mountSites.get(node);
}

/** Element rows whose head is the module's `karst/programs` `Program` import. */
function mountRowsOf(
  decoded: DecodedNfUnitV1,
  hostBindings: readonly SharedHostBinding[],
): readonly AuthoredSiteRosterRow[] {
  return decoded.unit.sites.filter((row) => {
    if (
      row.kind !== "element" ||
      row.head.kind !== "component" ||
      row.head.binding.scope !== "module"
    )
      return false;
    const head = row.head;
    return hostBindings.some(
      (binding) =>
        binding.specifier === "karst/programs" &&
        binding.slot === `${head.binding.modulePath}#${head.binding.localName}` &&
        ((binding.exportName === "Program" && (head.members?.length ?? 0) === 0) ||
          (binding.exportName === "*" &&
            head.members?.length === 1 &&
            head.members[0] === "Program")),
    );
  });
}

/** Give equal interned mount occurrences separate object identities without changing canonical NF. */
function copyAt(node: NormNode, path: readonly number[], index: number): NormNode {
  const children = mapChildren(node, (child) => child);
  if (index < path.length)
    children[path[index]!] = copyAt(childAt(node, path[index]!), path, index + 1);
  return { ...node, children };
}

export interface InterpreterInstancePreparationInput {
  readonly recordId: NfRecordId;
  readonly record: NfRecordV1;
  /** Decoded units by path, one per record unit. */
  readonly units: ReadonlyMap<string, DecodedNfUnitV1>;
  readonly library: InterpretedLibraryNamespace;
  /** The host value of each `record.hostBindings` slot. */
  readonly values: Readonly<Record<string, unknown>>;
  readonly libraries?: ReadonlyMap<string, InterpretedLibraryNamespace>;
  /**
   * The prepared instance this host runs: its registry, unit store (each held unit's site-stamped
   * node, host facts and bound origins, by unit id) and composition are reused.
   */
  readonly previous?: PreparedInterpreterInstance;
}

/**
 * The unit `prepared` received at `path`, before mount stamping (`prepared.units` holds the
 * stamped form); undefined when its record names no unit there.
 */
export function receivedInterpretedUnitOf(
  prepared: PreparedInterpreterInstance,
  path: string,
): DecodedNfUnitV1 | undefined {
  const row = prepared.record.units.find((unit) => unit.path === path);
  return row === undefined ? undefined : nfHostUnitValue(prepared.hostUnits, row.unitId)?.decoded;
}

/** The units `prepared` received, before mount stamping, by the issuer's ids. */
export function receivedInterpretedUnitsOf(
  prepared: PreparedInterpreterInstance,
): ReadonlyMap<NfUnitId, DecodedNfUnitV1> {
  return new Map(
    prepared.record.units.map(({ unitId }) => [
      unitId,
      nfHostUnitValue(prepared.hostUnits, unitId)!.decoded,
    ]),
  );
}

/** The host binding rows `mountRowsOf` reads: a unit's mount stamps depend on them and its sites only. */
function mountBindingsKey(hostBindings: readonly SharedHostBinding[]): string {
  return JSON.stringify(
    hostBindings.flatMap((binding) =>
      binding.specifier === "karst/programs" ? [[binding.slot, binding.exportName]] : [],
    ),
  );
}

/**
 * Steps 2-5 of the install: assemble and admit the view of `record` over `units` by
 * reference, qualify each unit against the host registry, compose the execution, bind source
 * origins and stamp application mount sites. No link, relink, encode or hash runs here.
 *
 * With `previous`, a unit its store holds by id (a unit of the running record, an earlier preview or
 * its base) keeps its stamped node, its host facts (`qualifyNfRecordForHost` reuses them while the
 * record rows they read are unchanged) and its origins; only other units are stamped, qualified and
 * walked for origins. The registry is the running one while the record's host tables and values
 * are unchanged.
 */
export function prepareInterpreterInstanceFromUnits(
  input: InterpreterInstancePreparationInput,
): PreparedInterpreterInstance {
  workCount("client-runtime.interpreted-prepare.units", input.record.units.length);
  return workTimed("client-runtime.interpreted-prepare", () => {
    const { record, values } = input;
    const native = clientSolidWebOf(input.library);
    if (!native.ok) refuseInterpretedInstall([native.diagnostic]);
    const previous =
      input.previous !== undefined && isPreparedInterpreterInstance(input.previous)
        ? input.previous
        : undefined;
    const hostUnits = previous?.hostUnits ?? createNfHostUnitStore<PreparedInterpretedUnitV1>();
    const registry = createSharedHostBindingRegistry(
      record.hostBindings.map((binding) => {
        if (!Object.hasOwn(values, binding.slot))
          refuseInterpretedInstall([
            {
              code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
              reason: "unsupported-external-binding",
              binding: binding.slot,
            },
          ]);
        return { binding, value: values[binding.slot] };
      }),
      record.callGrants,
      previous?.registry,
    );
    if (previous !== undefined && registry === previous.registry)
      workCount("client-runtime.interpreted-prepare.registry-reused");
    markLibraryComponents(
      record.hostBindings.map((binding) => values[binding.slot]),
      input.library,
    );
    const mountKey = mountBindingsKey(record.hostBindings);
    const units = new Map<string, DecodedNfUnitV1>();
    const kept = new Map<string, PreparedInterpretedUnitV1>();
    const stamps: (readonly [DecodedNfUnitV1, readonly AuthoredSiteRosterRow[]])[] = [];
    for (const { path, unitId } of record.units) {
      const decoded = input.units.get(path);
      if (decoded === undefined)
        throw new InterpError(
          "KST_INTERPRETER_EVALUATION_INVALID",
          `interpreted NF record names an absent unit: ${path}`,
        );
      const prior = nfHostUnitValue(hostUnits, unitId);
      if (prior !== undefined && prior.mountKey === mountKey) {
        units.set(path, prior.admitted);
        kept.set(path, prior);
        continue;
      }
      const rows = mountRowsOf(decoded, record.hostBindings);
      let module = decoded.node;
      for (const row of rows)
        module = copyAt(
          module,
          row.occurrencePath.map((step) => step.index),
          0,
        );
      const admitted = rows.length === 0 ? decoded : { unit: decoded.unit, node: module };
      units.set(path, admitted);
      if (rows.length > 0) stamps.push([admitted, rows]);
    }
    const admitted = admitNfRecordView({ record, id: input.recordId, units });
    // A record and units that do not form one view are units that contradict their record.
    if (!admitted.ok) throw new NfUnitError(nfUnitDiagnostic("malformed", "units"));
    const composed = qualifyNfRecordForHost({
      store: hostUnits,
      admitted: admitted.record,
      record,
      units,
      hostRegistry: registry,
      ...(previous === undefined ? {} : { previous: previous.execution }),
    });
    if (!composed.ok) refuseInterpretedInstall(composed.diagnostics);
    for (const [unit, rows] of stamps) {
      for (const row of rows) {
        let node = unit.node;
        for (const step of row.occurrencePath) node = childAt(node, step.index);
        if (node.id !== row.contentId)
          throw new InterpError(
            "KST_INTERPRETER_EVALUATION_INVALID",
            "application mount site differs from its canonical source",
          );
        mountSites.set(node, row.ref);
      }
    }
    // Origins are bound per unit from its own site rows and composed under the record's roster id;
    // a kept unit keeps its bound origins.
    const unitOrigins = new Map<string, InterpreterUnitSourceOriginsV1>();
    if (record.siteRosterId !== null) {
      workTimed("client-runtime.interpreted-source-origins", () => {
        for (const { path } of record.units) {
          const prior = kept.get(path)?.origins;
          if (prior !== undefined) {
            workCount("client-runtime.interpreted-origins.reused");
            unitOrigins.set(path, prior);
            continue;
          }
          workCount("client-runtime.interpreted-origins.bound");
          const unit = units.get(path)!;
          unitOrigins.set(
            path,
            bindInterpreterUnitSourceOriginsV1({
              path,
              module: unit.node,
              sites: unit.unit.sites,
              reader: INTERPRETER_ORIGIN_NF_READER,
            }),
          );
        }
      });
    }
    const sourceOrigins =
      record.siteRosterId === null
        ? undefined
        : composeInterpreterSourceOriginsFromUnitsV1({
            rosterId: record.siteRosterId,
            units: record.units.map(({ path }) => unitOrigins.get(path)!),
          });
    const prepared: PreparedInterpreterInstance = Object.freeze({
      recordId: input.recordId,
      record,
      units,
      library: input.library,
      web: native.web,
      libraries: input.libraries ?? new Map(),
      values: Object.freeze({ ...values }),
      registry,
      execution: composed.execution,
      view: admittedNfClaimOwnerV1(admitted.record)!.view,
      profile: record.profile.relaxed,
      sourceOrigins,
      hostUnits,
    });
    for (const { path, unitId } of record.units) {
      const origins = unitOrigins.get(path);
      if (kept.has(path) && kept.get(path)!.origins === origins) continue;
      keepNfHostUnitValue(
        hostUnits,
        unitId,
        Object.freeze({
          decoded: input.units.get(path)!,
          mountKey,
          admitted: units.get(path)!,
          origins,
        }),
      );
    }
    PREPARED_INSTANCES.add(prepared);
    return prepared;
  });
}

export interface InterpreterInstallBase {
  /** The issuer's id of `record` (the successor message's `record.id`). */
  readonly recordId: NfRecordId;
  readonly record: NfRecordV1;
  /** Units delivered with the record, decoded, by the issuer's ids. */
  readonly units: ReadonlyMap<NfUnitId, DecodedNfUnitV1>;
  /** Units the host retains from earlier installs, by id; a record unit `units` lacks comes from here. */
  readonly retained?: ReadonlyMap<NfUnitId, DecodedNfUnitV1>;
  /** The served client library: its Solid web runtime and generated server-reference factory. */
  readonly library: InterpretedLibraryNamespace;
  /**
   * Import one installed host library through the module broker. Called once per distinct
   * `installedLibraryId` the host does not already hold (an application graph keeps its own).
   */
  readonly importLibrary: (binding: SharedHostBinding) => Promise<InterpretedLibraryNamespace>;
}

export interface ApplicationInstallInput extends InterpreterInstallBase {
  readonly kind: "application";
  /** The installed browser store whose one graph runs the record. */
  readonly store: ClientStore;
  /** The client's slot reference (`_$ref`): interpreted reads of ESM components and module scopes. */
  readonly ref: (slot: SlotId) => (props: unknown) => unknown;
  /** The successor message's record-keyed state evidence; absent or null: coded resets. */
  readonly correspondence?: InterpreterRecordCorrespondenceV1 | null;
  /**
   * The project release this record runs for: the page observation's `project` basis, moving
   * with the record when the install commits. Absent: its output resolves `basis-unknown`.
   */
  readonly release?: ObservationReleaseV1;
}

/** A program mount: it instantiates and updates `prepared` itself; there are no slots. */
export interface ProgramInstallInput extends InterpreterInstallBase {
  readonly kind: "program";
  /** The prepared instance the mount runs: unchanged units' preparation is reused (`prepareInterpreterInstanceFromUnits`). */
  readonly previous?: PreparedInterpreterInstance;
}

export interface InterpreterInstallation {
  readonly prepared: PreparedInterpreterInstance;
  /** The record's units as decoded (never site-stamped), by id: what the host retains for the next install. */
  readonly units: ReadonlyMap<NfUnitId, DecodedNfUnitV1>;
}

export interface ApplicationInstallation extends InterpreterInstallation {
  /** The patch loader's interpreted input (`applyReservedPatch`), or `defineInterpretedSlots` at a cold open. */
  readonly successor: InterpretedSlotSuccessor;
}

/**
 * The one client install operation: install an NF record
 * and its units without linking. It imports each host library once, builds the host registry,
 * admits the view, qualifies each unit and composes, binds origins and mount sites, and, for an
 * application client, builds the externals resolver, every slot's registration and the cross-host
 * stubs from the units' rows. Stubs are created when a unit's module-scope slot registers. A unit
 * whose path and transport rows match the running graph's cells keeps those stubs and query
 * bindings, unless the successor replaces the instance, which rebuilds every unit's cells.
 */
export async function installInterpreterInstance(
  input: ApplicationInstallInput,
): Promise<ApplicationInstallation>;
export async function installInterpreterInstance(
  input: ProgramInstallInput,
): Promise<InterpreterInstallation>;
export async function installInterpreterInstance(
  input: ApplicationInstallInput | ProgramInstallInput,
): Promise<ApplicationInstallation | InterpreterInstallation> {
  // Step 1: one import per installed library; a library the running graph holds is not re-imported.
  const installed =
    input.kind === "application" ? interpretedGraphOf(input.store).libraries : undefined;
  const libraries = new Map<string, InterpretedLibraryNamespace>();
  for (const binding of input.record.hostBindings) {
    if (libraries.has(binding.installedLibraryId)) continue;
    libraries.set(
      binding.installedLibraryId,
      installed?.get(binding.installedLibraryId) ?? (await input.importLibrary(binding)),
    );
  }
  return input.kind === "application"
    ? installInterpreterInstanceWithLibraries({ ...input, libraries })
    : installInterpreterInstanceWithLibraries({ ...input, libraries });
}

/** `installInterpreterInstance` once every installed library is resolved, by `installedLibraryId`. */
export type InterpreterInstallWithLibraries<T extends InterpreterInstallBase> = Omit<
  T,
  "importLibrary"
> & { readonly libraries: ReadonlyMap<string, InterpretedLibraryNamespace> };

/**
 * The install operation with its host libraries already resolved: synchronous, so a cold reveal
 * installs its record inside its one synchronous transaction.
 */
export function installInterpreterInstanceWithLibraries(
  input: InterpreterInstallWithLibraries<ApplicationInstallInput>,
): ApplicationInstallation;
export function installInterpreterInstanceWithLibraries(
  input: InterpreterInstallWithLibraries<ProgramInstallInput>,
): InterpreterInstallation;
export function installInterpreterInstanceWithLibraries(
  input:
    | InterpreterInstallWithLibraries<ApplicationInstallInput>
    | InterpreterInstallWithLibraries<ProgramInstallInput>,
): ApplicationInstallation | InterpreterInstallation {
  const { record } = input;
  workCount("client-runtime.interpreted-install.units", record.units.length);
  const byPath = new Map<string, DecodedNfUnitV1>();
  const byId = new Map<NfUnitId, DecodedNfUnitV1>();
  for (const { path, unitId } of record.units) {
    const decoded = input.units.get(unitId) ?? input.retained?.get(unitId);
    if (decoded === undefined)
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        `interpreted NF record names a unit the host does not hold: ${unitId}`,
      );
    if (decoded.unit.path !== path)
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        `interpreted unit ${unitId} is not the record's unit at ${path}`,
      );
    byPath.set(path, decoded);
    byId.set(unitId, decoded);
  }
  const graph = input.kind === "application" ? interpretedGraphOf(input.store) : undefined;
  const libraries = new Map<string, InterpretedLibraryNamespace>();
  for (const binding of record.hostBindings) {
    // A library the running graph installed is never replaced by a successor's.
    const namespace =
      graph?.libraries.get(binding.installedLibraryId) ??
      input.libraries.get(binding.installedLibraryId);
    if (typeof namespace !== "object" || namespace === null) {
      refuseInterpretedInstall([
        {
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "unsupported-external-binding",
          binding: binding.slot,
        },
      ]);
    }
    libraries.set(binding.installedLibraryId, namespace);
  }
  const values: Record<string, unknown> = {};
  for (const binding of record.hostBindings) {
    const namespace = libraries.get(binding.installedLibraryId)!;
    if (binding.exportName !== "*" && !Object.hasOwn(namespace, binding.exportName)) {
      refuseInterpretedInstall([
        {
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "unsupported-external-binding",
          binding: binding.slot,
        },
      ]);
    }
    values[binding.slot] = binding.exportName === "*" ? namespace : namespace[binding.exportName];
  }
  // The running instance lends its unchanged units' preparation: the application graph's, or the mount's.
  const previous = input.kind === "application" ? graph!.prepared : input.previous;
  const prepared = prepareInterpreterInstanceFromUnits({
    recordId: input.recordId,
    record,
    units: byPath,
    library: input.library,
    values,
    libraries,
    ...(previous === undefined ? {} : { previous }),
  });
  if (input.kind === "program") return Object.freeze({ prepared, units: byId });
  return Object.freeze({
    prepared,
    units: byId,
    successor: applicationSuccessorOf(input, prepared, graph!),
  });
}

/** One unit's transport cells and the module-scope record names its operations are exposed under. */
interface InterpretedUnitCells {
  readonly contribution: ApplicationClientContribution;
  readonly recordCells: ReadonlyMap<string, unknown>;
}
/** The record names of a running contribution's operation cells, kept for a unit that reuses it. */
const RECORD_CELLS = new WeakMap<ApplicationClientContribution, ReadonlyMap<string, unknown>>();

/**
 * The key of a unit's transport cells: its path and the rows its cells are built from. A
 * `crossHost` row contributes only its slot and call; its `entryId` moves with a server body edit,
 * which the cells never read (a callable change already changes the server reference id).
 */
function transportCellsKey(path: string, unit: DecodedNfUnitV1["unit"]): string {
  return `${path}\n${JSON.stringify([unit.operations, unit.queries, unit.actions, unit.crossHost.map((row) => [row.localSlot, row.call])])}`;
}

/**
 * A unit's read rows, bound as one batch through the store's capability. A row's
 * `occurrencePath` must name, in the unit's module, a call (`Call`, or the `ChainCall` segment of
 * an optional call) or a `Call` argument inside a module-level component; anything else is a
 * producer fault (KST_INTERPRETER_EVALUATION_INVALID), never a read silently left unbound.
 */
function interpretedReadBindings(
  path: string,
  unit: DecodedNfUnitV1["unit"],
  prepared: PreparedInterpreterInstance,
  reads: ClientManagedQueryReads | undefined,
): readonly ApplicationNativeReadBinding[] {
  if (unit.reads.length === 0) return [];
  if (reads === undefined)
    throw new InterpError(
      "KST_INTERPRETER_EVALUATION_INVALID",
      "managed query read rows lack the client's read capability",
    );
  const root = prepared.view.project.files.find((file) => file.path === path)?.module;
  if (root === undefined)
    throw new InterpError("KST_INTERPRETER_EVALUATION_INVALID", "read rows name no module");
  const rows = unit.reads.map((row) => {
    const site = nfQueryReadSiteV1(root, row.occurrencePath);
    if (site === undefined)
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        `managed query read row ${row.queryUseSiteId} names no component query read`,
      );
    const { declaration, argument } = site;
    const contract = row.contract.arguments as { elements?: unknown; rest?: unknown };
    const component = ComponentDecl.name(declaration as NormNodeOf<"ComponentDecl">);
    return {
      row,
      key: interpretedReadKey(path, declaration.id, site.below),
      argument,
      component,
      ownerSlot: `${path}#${component}`,
      zeroParameter:
        Array.isArray(contract.elements) &&
        contract.elements.length === 0 &&
        contract.rest === undefined,
    };
  });
  const openers = reads.bind(
    rows.map(({ row, ownerSlot }) =>
      Object.freeze({
        admission: Object.freeze({
          queryId: row.queryId,
          arguments: row.contract.arguments,
          result: row.contract.result,
        }),
        options: Object.freeze({
          owner: ownerSlot,
          occurrence: row.queryUseSiteId,
          delivery: row.delivery,
          target: Object.freeze({ queryId: row.queryId }),
        }),
      }),
    ),
  );
  return rows.map(({ row, key, argument, component, ownerSlot, zeroParameter }, at) =>
    Object.freeze({
      key,
      argument,
      queryId: row.queryId,
      modulePath: path,
      component,
      ownerSlot,
      signature: `${key}\n${JSON.stringify(row)}`,
      zeroParameter,
      open: openers[at]!,
    }),
  );
}

/**
 * The installed `@solidjs/router` constructor (`query`, `action`) a unit row's slot binds: the
 * slot's named import of it, or that member of the slot's namespace import (`Router.query`).
 */
function installedRouterConstructor(
  prepared: PreparedInterpreterInstance,
  slot: string,
  exportName: "query" | "action",
): unknown {
  const binding = prepared.record.hostBindings.find(
    (row) =>
      row.slot === slot &&
      row.specifier === "@solidjs/router" &&
      (row.exportName === exportName || row.exportName === "*"),
  );
  if (binding === undefined) return undefined;
  const value = prepared.values[binding.slot];
  if (binding.exportName === exportName) return value;
  return typeof value === "object" && value !== null && Object.hasOwn(value, exportName)
    ? (value as Readonly<Record<string, unknown>>)[exportName]
    : undefined;
}

/**
 * Step 7: the stubs of one unit, built from its rows through the patch's binders. Operations use
 * the admitted operation binder or the Managed Router action binder; a query binds its plan in the
 * unit's own module-scope slot (its owner slot) and correlates when the interpreted
 * module calls its installed `@solidjs/router` `query` constructor.
 */
function interpretedUnitCells(
  path: string,
  unit: DecodedNfUnitV1["unit"],
  prepared: PreparedInterpreterInstance,
  ports: InterpretedSlotPorts,
): InterpretedUnitCells {
  workCount("client-runtime.interpreted-stubs.operations", unit.operations.length);
  workCount("client-runtime.interpreted-stubs.queries", unit.queries.length);
  const operations = new Map<string, unknown>();
  for (const row of unit.operations) {
    const cell =
      "actionProjectionId" in row.binding
        ? ports.bindManagedRouterAction(row.binding)
        : ports.bindServerOperation(row.binding);
    if (typeof cell !== "function")
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "server operation binder returned no closure",
      );
    operations.set(row.serverReferenceId, cell);
  }
  const queries = new Map<string, unknown>();
  const nativeQueries: ApplicationNativeQueryBinding[] = [];
  const createReference = prepared.library["_$createGeneratedSolidServerReference"];
  for (const row of unit.queries) {
    if (typeof createReference !== "function")
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "client library lacks the generated server reference factory",
      );
    const constructor = installedRouterConstructor(prepared, row.constructorSlot, "query");
    if (typeof constructor !== "function")
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "native query constructor lacks installed binding evidence",
      );
    // The one admitted wrapper row (`relaxed-live/v1`): its exact installed export.
    const liveRefreshBinding =
      row.liveRefreshSlot === undefined
        ? undefined
        : prepared.record.hostBindings.find(
            (binding) =>
              binding.slot === row.liveRefreshSlot &&
              binding.specifier === "karst/reactive-data" &&
              binding.exportName === "withLiveRefresh",
          );
    const liveRefresh =
      liveRefreshBinding === undefined ? undefined : prepared.values[liveRefreshBinding.slot];
    if (row.liveRefreshSlot !== undefined && typeof liveRefresh !== "function") {
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "native query live-refresh wrapper lacks installed binding evidence",
      );
    }
    const correlator = ports.bindNativeRouterQuery(
      Object.freeze({
        ownerSlot: moduleScopeSlot(path),
        querySiteId: row.querySiteId,
        queryId: row.queryId,
        queryVersion: row.queryVersion,
        sourceServerReferenceId: row.sourceServerReferenceId,
        routerKey: row.routerKey,
        arguments: row.contract.arguments,
        result: row.contract.result,
      }),
    );
    if (typeof correlator !== "function")
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "native Router query binder returned no correlator",
      );
    let source: unknown;
    const reference = (
      createReference as (
        id: string,
        transport: "query",
        invoke: (...args: unknown[]) => unknown,
      ) => unknown
    )(row.sourceServerReferenceId, "query", (...args: unknown[]) => {
      if (typeof source !== "function") throw NATIVE_QUERY_SOURCE_REFUSAL;
      return (source as (...args: unknown[]) => unknown)(...args);
    });
    queries.set(row.queryId, reference);
    nativeQueries.push(
      Object.freeze({
        modulePath: path,
        declarationNodeId: row.declarationNodeId,
        callNodeId: row.callNodeId,
        constructor: constructor as Function,
        ...(liveRefresh === undefined ? {} : { liveRefresh: liveRefresh as Function }),
        correlate: (query: unknown) => {
          source = correlator(query);
        },
      }),
    );
  }
  // A Router action's managed binding, dispatched as managed (optimism observes it). It answers
  // through single-flight when the installation can capture the active view, and directly when a
  // live interpreted read has no row (`managedQueryViewAnswersDirectly`).
  const nativeActions = unit.actions.map((row): ApplicationNativeActionBinding => {
    const constructor = installedRouterConstructor(prepared, row.constructorSlot, "action");
    if (typeof constructor !== "function")
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "native action constructor lacks installed binding evidence",
      );
    const source = ports.bindManagedRouterAction(row.binding);
    if (typeof source !== "function")
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "managed Router action binder returned no closure",
      );
    return Object.freeze({
      modulePath: path,
      declarationNodeId: row.declarationNodeId,
      callNodeId: row.callNodeId,
      constructor: constructor as Function,
      source,
    });
  });
  const links = new Map<string, unknown>(
    unit.crossHost.map((row) => [
      row.localSlot,
      row.call.kind === "operation"
        ? operations.get(row.call.serverReferenceId)
        : row.call.kind === "query"
          ? queries.get(row.call.queryId)
          : undefined,
    ]),
  );
  const contribution: ApplicationClientContribution = Object.freeze({
    resolveCrossHost: links.size === 0 ? undefined : (slot: string) => links.get(slot),
    nativeQueries: Object.freeze(nativeQueries),
    nativeActions: Object.freeze(nativeActions),
  });
  const recordCells = new Map(
    unit.operations.flatMap((row) =>
      row.recordName === undefined
        ? []
        : [[row.recordName, operations.get(row.serverReferenceId)] as const],
    ),
  );
  RECORD_CELLS.set(contribution, recordCells);
  return { contribution, recordCells };
}

const refuseUnboundPreviewPort = (): never => {
  throw new InterpError(
    "KST_INTERPRETER_EVALUATION_INVALID",
    "preview unit without transport rows bound a transport cell",
  );
};
const NO_PREVIEW_PORTS: InterpretedSlotPorts = Object.freeze({
  bindServerOperation: refuseUnboundPreviewPort,
  bindManagedRouterAction: refuseUnboundPreviewPort,
  bindNativeRouterQuery: refuseUnboundPreviewPort,
});

/**
 * An agent preview's transport over the running graph, built as a release's slot registrations and
 * graph step build it: a unit whose transport rows the running record has keeps those cells (as
 * a release's `kept`), and each other unit builds its own through the ports `open` returns for its
 * module-scope slot, `open` being called once with every such slot that has transport rows and the
 * slot of each `saved` unit with queries that `prepared` drops (none: not called); a unit the
 * running record runs keeps its read bindings, any other binds its rows. Complete over `prepared`'s
 * units.
 */
export function previewUnitBindingsOf(
  prepared: PreparedInterpreterInstance,
  saved: Pick<PreparedInterpreterInstance, "units">,
  running: ReadonlyMap<string, ApplicationClientContribution>,
  runningReads: ReadonlyMap<NfUnitId, readonly ApplicationNativeReadBinding[]>,
  managedQueryReads: ClientManagedQueryReads | undefined,
  open: (slots: ReadonlySet<SlotId>) => {
    readonly portsFor: (slot: SlotId) => InterpretedSlotPorts;
  },
): {
  readonly unitCells: ReadonlyMap<string, ApplicationClientContribution>;
  readonly reads: ReadonlyMap<NfUnitId, readonly ApplicationNativeReadBinding[]>;
} {
  const keys: string[] = [];
  const built = new Map<string, ApplicationClientContribution>();
  const reads = new Map<NfUnitId, readonly ApplicationNativeReadBinding[]>();
  const building: (readonly [string, DecodedNfUnitV1["unit"], string])[] = [];
  for (const { path, unitId } of prepared.record.units) {
    const unit = prepared.units.get(path)!.unit;
    if (unit.crossHost.some((row) => row.call.kind === "program"))
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        `application interpreted unit ${path} has a cross-host link without a transport row`,
      );
    const key = transportCellsKey(path, unit);
    keys.push(key);
    if (!running.has(key)) building.push([path, unit, key]);
    const bound =
      runningReads.get(unitId) ?? interpretedReadBindings(path, unit, prepared, managedQueryReads);
    if (bound.length > 0) reads.set(unitId, bound);
  }
  // A unit with no transport rows builds empty cells and binds nothing. A saved unit with queries the
  // candidate drops (a page moved into its folder) loses their correlations, as a removed slot does
  // in a release.
  const binding = building.filter(
    ([, unit]) => unit.operations.length + unit.queries.length + unit.actions.length > 0,
  );
  const droppedSlots = [...saved.units]
    .filter(([path, { unit }]) => !prepared.units.has(path) && unit.queries.length > 0)
    .map(([path]) => moduleScopeSlot(path));
  const transport =
    binding.length + droppedSlots.length === 0
      ? undefined
      : open(new Set([...binding.map(([path]) => moduleScopeSlot(path)), ...droppedSlots]));
  for (const [path, unit, key] of building)
    built.set(
      key,
      interpretedUnitCells(
        path,
        unit,
        prepared,
        transport?.portsFor(moduleScopeSlot(path)) ?? NO_PREVIEW_PORTS,
      ).contribution,
    );
  // In record order, as a release's graph step joins them (`crossHostOf` answers in that order).
  const unitCells = new Map(keys.map((key) => [key, running.get(key) ?? built.get(key)!]));
  return { unitCells, reads };
}

/** Steps 6, 8 and 9 for an application client: externals, slot registrations and the staged graph. */
function applicationSuccessorOf(
  input: Pick<ApplicationInstallInput, "ref" | "correspondence" | "release">,
  prepared: PreparedInterpreterInstance,
  graph: ReturnType<typeof interpretedGraphOf>,
): InterpretedSlotSuccessor {
  const { record } = prepared;
  const { ref } = input;
  // Step 6: an ESM component is its slot; any other ESM value is read from its module-scope record.
  const targets = new Map(record.externalTargets.map((row) => [row.slot, row]));
  const externals = (slot: string): unknown => {
    const row = targets.get(slot);
    if (row === undefined)
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "external target is not installed",
      );
    if (row.bindingKind === "component")
      return ref(`${row.targetModulePath}#${row.exportName}` as SlotId);
    const scope = ref(moduleScopeSlot(row.targetModulePath))({}) as () => Readonly<
      Record<string, unknown>
    >;
    return scope()[moduleScopeBindingName(row.targetModulePath, row.exportName)];
  };
  // Step 8: one module-scope slot per unit (it builds the unit's stubs) and one slot per entry.
  const staged = new Map<string, InterpretedUnitCells>();
  const slots = new Map<SlotId, InterpretedSlotRegistration>();
  // Entries by module: each unit reads its own, so the roster is walked once, not once per unit.
  const entriesByPath = new Map<string, (typeof record.entries)[number][]>();
  for (const entry of record.entries) {
    const rows = entriesByPath.get(entry.modulePath);
    if (rows === undefined) entriesByPath.set(entry.modulePath, [entry]);
    else rows.push(entry);
  }
  // Decided once, here: the loader selects the slots it re-runs from it before anything lands.
  const replacesInstance = graph.replacesInstance(prepared);
  const cellKeys = new Map<string, string>();
  for (const { path, unitId } of record.units) {
    const unit = prepared.units.get(path)!.unit;
    const cellsKey = transportCellsKey(path, unit);
    cellKeys.set(path, cellsKey);
    // A unit whose transport rows are unchanged keeps the running cells: its stubs, and its query
    // bindings, whose adapters then carry over and whose declarations need no re-evaluation. A
    // replaced instance builds every unit's cells again.
    const running = replacesInstance ? undefined : graph.unitCells.get(cellsKey);
    const kept =
      running === undefined
        ? undefined
        : { contribution: running, recordCells: RECORD_CELLS.get(running)! };
    if (unit.crossHost.some((row) => row.call.kind === "program")) {
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        `application interpreted unit ${path} has a cross-host link without a transport row`,
      );
    }
    const entries = entriesByPath.get(path) ?? [];
    const names = unit.owned
      .filter(
        (row) =>
          row.cellKind === "state" || !entries.some((entry) => entry.exportName === row.localName),
      )
      .map((row) => row.localName);
    slots.set(
      moduleScopeSlot(path),
      Object.freeze({
        key: unitId,
        bindsTransport: kept === undefined,
        register: (ports: InterpretedSlotPorts) => {
          const cells = kept ?? interpretedUnitCells(path, unit, prepared, ports);
          staged.set(path, cells);
          return () => {
            const scope: Record<string, unknown> = {};
            for (const name of names) {
              Object.defineProperty(scope, moduleScopeBindingName(path, name), {
                enumerable: true,
                get: () => graph.handle.read(path, name),
              });
            }
            for (const [name, cell] of cells.recordCells) {
              Object.defineProperty(scope, moduleScopeBindingName(path, name), {
                enumerable: true,
                get: () => cell,
              });
            }
            return scope;
          };
        },
      }),
    );
    for (const entry of entries) {
      slots.set(
        entry.entryId as SlotId,
        Object.freeze({
          key: entry.entryId,
          bindsTransport: false,
          register: () => interpretedEntryBody(graph.handle, entry.entryId),
        }),
      );
    }
  }
  const removed = Object.freeze([...graph.slots].filter((slot) => !slots.has(slot)));
  return Object.freeze({
    recordId: prepared.recordId,
    slots,
    removed,
    replacesInstance,
    // Step 9: the complete contribution set. A unit whose module-scope slot did not re-land in
    // this patch keeps the cells the running graph installed for its transport rows.
    graph: () => {
      const running = graph.unitCells;
      const unitCells = new Map<string, ApplicationClientContribution>();
      // A unit the running graph runs keeps its read bindings; any other binds its rows now.
      const reads = new Map<NfUnitId, readonly ApplicationNativeReadBinding[]>();
      for (const { path, unitId } of record.units) {
        const bound =
          graph.reads.get(unitId) ??
          interpretedReadBindings(
            path,
            prepared.units.get(path)!.unit,
            prepared,
            graph.managedQueryReads,
          );
        if (bound.length > 0) reads.set(unitId, bound);
      }
      for (const { path } of record.units) {
        const cellsKey = cellKeys.get(path)!;
        const cells = staged.get(path)?.contribution ?? running.get(cellsKey);
        if (cells === undefined)
          throw new InterpError(
            "KST_INTERPRETER_EVALUATION_INVALID",
            `interpreted unit ${path} has no installed cross-host stubs`,
          );
        unitCells.set(cellsKey, cells);
      }
      return graph.stage({
        prepared,
        release: input.release,
        externals,
        unitCells,
        reads,
        slots: new Set(slots.keys()),
        correspondence: input.correspondence ?? null,
        replacesInstance,
      });
    },
  });
}
