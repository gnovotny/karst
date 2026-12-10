/**
 * In-worker SSR render adapter (`docs/specs/client-delivery.md#server-rendering`).
 *
 * It installs one image's entry (`uiModules/main.js`) and its content-named owner factories once,
 * with all module scopes registered before component initializers, then renders the plan's
 * generated route entry per request through native Solid. The adapter owns no Solid runtime: the
 * worker injects the exact server Solid instance its UI modules import, so the reactive core,
 * hydration serializer and Router context are one instance. This module must stay free of runtime
 * Solid imports; the worker bundles it separately.
 *
 * Installer shape: `_$ref` calls the compiled body directly, module scope is evaluated
 * once per installation, `_$at` passes the component through and applies the plan-derived lowering:
 * native `clientOnly` for client-only slots at `_$at` time, and a native `Loading` at each derived
 * region when the wrapper renders (the owner of a site comes from the `_$sites` table, never from
 * DOM position).
 */
import {
  UI_NATIVE_FRAME_ROOT_ID_V1,
  uiLevelledRouteChainV1,
  uiNativeSlotAddressV1,
  uiRouteLevelFrameAddressV1,
  uiRouteLevelFrameIdV1,
  type NativeRouterOutput,
  type NativeServerIdentitiesV1,
  type NativeServerIdentityQueryV1,
  type UiPlanV1,
  type UiOccurrenceV1,
  uiPlanSiteKeyV1,
  type SsrEvidenceTableV1,
} from "@karst/atlas";
import {
  validateQueryResponseMetadataV3,
  type QueryResponseMetadataV3,
} from "@karst/server-operation/query";
import {
  createTransportQuery,
  decodeTransportJson,
  encodeTransportTuple,
  TRANSPORT_CODEC_HEADER,
} from "@karst/server-operation";

import {
  ADMITTED_SERVER_OPERATION_BINDER_REFUSAL,
  HELM_ROOT_ROUTED_ENTRY,
  HELM_ROOT_SLOT_NAME,
  GENERATED_ROOT_CLIENT_ONLY,
  GENERATED_ROOT_FAULT_PORT,
  MANAGED_QUERY_READ_BINDER,
  NATIVE_ROUTER_QUERY_BINDER,
  nativeRouterNotFoundHtmlV1,
  nativeRouterNotFoundV1,
  type NativeRouterNotFoundDepsV1,
} from "@karst/client-runtime/image-shared";
import {
  showSlotDefinitionMembers,
  unfinishedModuleScope,
} from "@karst/client-runtime/image-shared";
import {
  pageRoutesOfRouterV1,
  recordRoutesRegistryV1,
  type PageRoutesV1,
} from "@karst/client-runtime/image-shared";
import { SsrEvidenceRecorderV1, SsrObservationV1 } from "./ssr-observation";

/** Context property the emitted `_$uiRenderContext` reads for generic server reads. */
export const UI_RENDER_READ_BINDER_KEY = "_$bindUiRenderRead" as const;
/** Same prefix the browser's live-query hydration reads (`live-query-refresh.ts`). */
export const UI_RENDER_QUERY_METADATA_PREFIX = "_$karst.query-binding:" as const;
/**
 * Request-local refusal sink. The emitted render runtime calls it before throwing KST_ACTION_DURING_RENDER, so a
 * refusal an authored error owner catches still classifies the render as refused, also after the shell.
 */
export const UI_RENDER_REFUSAL_SINK = Symbol.for("karst.ui-render.refusal-sink.v1");
const UI_RENDER_STATE = Symbol.for("karst.ui-render.state.v1");
/** Uncoded SSR render failure; the original error text never leaves the worker. */
export const UI_RENDER_FAILED_CODE = "KST_SSR_RENDER_FAILED" as const;

/** SSR render-read invariant (system): a malformed host answer or a lost pending binding. */
export const UI_RENDER_READ_INVARIANT_CODE = "KST_SSR_SERVER_READ_FAILED" as const;
/** A server read during UI module-scope evaluation (user): its value would be shared by requests. */
export const UI_RENDER_MODULE_SCOPE_READ_CODE = "KST_SERVER_READ_IN_MODULE_SCOPE" as const;

/**
 * Read-path faults. Before the shell each is recorded where it is raised, so an authored error
 * owner that catches it cannot turn the render into a success.
 */
const READ_FAULT_CODES: ReadonlySet<string> = new Set([
  "KST_ACTION_DURING_RENDER",
  "KST_SERVER_TRANSPORT_UNAVAILABLE",
  "KST_WRITE_IN_QUERY",
  "KST_QUERY_HOST_AUTHORITY_FAILED",
  UI_RENDER_READ_INVARIANT_CODE,
]);
/** Before the shell, codes no client render may recover: the render is `failed` with `eligible: false`. */
const INELIGIBLE_CODES: ReadonlySet<string> = new Set([
  "KST_UI_PLAN_INVALID",
  "KST_SERVER_MODULE_UNAVAILABLE",
  "KST_QUERY_CAPABILITY_INVALID",
  "KST_CAPABILITY_USED_OUTSIDE_REQUEST",
  "KST_SERVER_TRANSPORT_UNAVAILABLE",
  "KST_WRITE_IN_QUERY",
  "KST_QUERY_HOST_AUTHORITY_FAILED",
  UI_RENDER_READ_INVARIANT_CODE,
]);
/**
 * Image, module and execution authority failures: an invalid plan or image reference
 * (KST_UI_PLAN_INVALID) and a refused managed-query capability (KST_QUERY_CAPABILITY_INVALID except response validation). With the
 * authority refusals of {@link isUiRenderAuthorityRefusalV1} they are the only faults that refuse
 * the document after the shell wherever they are raised; any other fault ends it only when no
 * recoverable region owns it (`afterShell`).
 */
const AUTHORITY_FAILURE_CODES: ReadonlySet<string> = new Set([
  "KST_UI_PLAN_INVALID",
  "KST_QUERY_CAPABILITY_INVALID",
]);

/**
 * After the shell, whether a fault refuses the document even inside a recoverable region, rather
 * than failing its section at its boundary, where the browser recovers it with a fresh render. Only
 * authority does: a browser re-render of that section could perform what the server refused, or
 * would run code the image does not admit. A fault no recoverable region owns ends the document as
 * well (`afterShell`), since no section can fail in its place. Every other fault, for example a server-function deadline (KST_SERVER_DEADLINE_EXCEEDED), a crashed server
 * module (KST_SERVER_MODULE_UNAVAILABLE), a capability the server function reached outside its request scope (KST_CAPABILITY_USED_OUTSIDE_REQUEST,
 * a fault in its own code), missing read infrastructure (KST_SERVER_TRANSPORT_UNAVAILABLE), a query identity fault (other
 * KST_QUERY_HOST_AUTHORITY_FAILED reasons), a read invariant (KST_SSR_SERVER_READ_FAILED) or a database fault (KST_DATABASE_EXECUTION_FAILED), fails its section:
 * the browser's fresh render reads through `/_server` under the same server authority and meets the
 * same answer, so it cannot bypass anything.
 */
/**
 * The first error record of a native wire batch: the Frame's own (`:error`, no key), a section's
 * (`seg:<key>:error`) or a live hole's (`hole:<key>:error`).
 */
function nativeErrorRecord(
  message: unknown,
): { readonly key: string | undefined; readonly error: unknown } | undefined {
  const records = (message as { readonly r?: Record<string, unknown> }).r;
  if (records === undefined) return undefined;
  for (const key of Object.keys(records)) {
    if (key === ":error") return { key: undefined, error: records[key] };
    if (key.endsWith(":error") && (key.startsWith("seg:") || key.startsWith("hole:"))) {
      return { key: key.slice(key.indexOf(":") + 1, -":error".length), error: records[key] };
    }
  }
  return undefined;
}

function refusesAfterShell(diagnostic: UiRenderDiagnosticV1): boolean {
  if (
    diagnostic.code === "KST_QUERY_CAPABILITY_INVALID" &&
    (diagnostic.params.reason === "native-query-envelope-missing" ||
      diagnostic.params.reason === "native-query-metadata-invalid")
  )
    return false;
  return isUiRenderAuthorityRefusalV1(diagnostic) || AUTHORITY_FAILURE_CODES.has(diagnostic.code);
}

/**
 * The `@solidjs/router` module UI renders import. It is the native Router plus one guard:
 * a Router action whose source is an admitted server reference refuses KST_ACTION_DURING_RENDER at its raise site
 * whenever it is invoked during a UI render, however it is called. Native Router crashes on a
 * direct call without router context before the refusing server reference runs, so the guard must
 * sit on the action itself. The guard resolves the render through its explicit scope; where no
 * request is identifiable while a render is active (a continuation of a native `await` without
 * async context) it refuses too. Outside a UI render (server modules, `/_server`) nothing changes.
 * The worker bundles this source with `@solidjs/web` bound to its shared server runtime.
 */
export const UI_RENDER_ROUTER_ENTRY_SOURCE = `export * from "@solidjs/router";
import { action as nativeAction } from "@solidjs/router";
import { getRequestEvent } from "@solidjs/web";
import { sharedConfig } from "solid-js/internal";
const renderState = Symbol.for("karst.ui-render.state.v1");
const refusalSink = Symbol.for("karst.ui-render.refusal-sink.v1");
const guard = Symbol.for("karst.ui-render.guard.v1");
function refuse(referenceId) {
  // The render resolved through its explicit scope. Where nothing names a request while a render
  // is active (a continuation of a native await without async context), the call cannot be told
  // apart from that render's: refuse it as unscoped.
  const view = sharedConfig[guard];
  const locals = view?.locals() ?? getRequestEvent()?.locals;
  if (locals !== undefined ? locals[renderState] === undefined : view?.active() !== true) return;
  const params = Object.freeze(locals !== undefined ? { referenceId } : { referenceId, reason: "unscoped" });
  const refusal = Object.freeze({ code: "KST_ACTION_DURING_RENDER", fault: "user",
    message: locals !== undefined
      ? "Managed action invoked during UI rendering"
      : "Managed action invoked with no request in scope while a UI render is active (after an await with no Solid owner)",
    params, repair: Object.freeze({ id: "move-managed-operation-out-of-render", params }) });
  if (typeof locals?.[refusalSink] === "function") locals[refusalSink](refusal);
  throw refusal;
}
function guarded(created, referenceId) {
  return new Proxy(created, {
    apply(target, self, args) { refuse(referenceId); return Reflect.apply(target, self, args); },
    get(target, key) {
      const value = Reflect.get(target, key, target);
      return key === "with" && typeof value === "function"
        ? (...args) => guarded(Reflect.apply(value, target, args), referenceId)
        : value;
    },
  });
}
export function action(fn, options) {
  const created = nativeAction(fn, options);
  const referenceId = typeof fn === "function" ? fn.id : undefined;
  return typeof referenceId === "string" && referenceId.length > 0 ? guarded(created, referenceId) : created;
}
`;

/** The public Router surface a route-level render composes (`@solidjs/router`'s `createRouter`). */
export interface UiRenderRouterV1 {
  readonly createRouter: (config: { readonly routes: unknown; readonly base?: string }) => unknown;
}

/** The server Solid instance the worker's UI modules import. */
export interface UiRenderSolidRuntimeV1 {
  readonly createComponent: (component: unknown, props: Record<string, unknown>) => unknown;
  readonly Loading: (props: Record<string, unknown>) => unknown;
  readonly Errored: (props: Record<string, unknown>) => unknown;
  readonly Show: (props: Record<string, unknown>) => unknown;
  readonly createSignal: (value: unknown) => readonly [() => unknown, (value: unknown) => void];
  readonly clientOnly: (load: () => Promise<unknown>) => unknown;
  readonly frameTransformDirectResult: <T>(
    component: T,
    options: { readonly id: string; readonly args?: readonly unknown[] },
  ) => T;
  readonly renderServerComponent: (
    component: (props: Record<string, unknown>) => unknown,
    /**
     * rc.10+: aborting `signal` abandons the render and disposes its root (authored cleanups run).
     * `onError` is `renderToStream`'s: the original error of each boundary report.
     * rc.15+ bounds a plain response after its first flush (`maxYields` 64, `maxDurationMs` 30 000;
     * `0` disables either) and then ends it `r: { ":complete": true, ":bound": bound }`. Not exported
     * by stock; `patches/@solidjs__web@<version>.patch` restores the export.
     */
    options: {
      readonly frame: { readonly id: string; readonly version: number };
      readonly manifest?: (moduleUrl: string) => {
        readonly js: readonly string[];
        readonly css: readonly string[];
      };
      readonly signal?: AbortSignal;
      readonly maxYields?: number;
      readonly maxDurationMs?: number;
      readonly onError?: (
        error: unknown,
        context: { readonly kind?: string; readonly handling?: string; readonly boundary?: string },
      ) => void;
    },
  ) => { readonly pipe: (writable: { write(record: unknown): void; end(): void }) => void };
  readonly renderToStream: (
    render: () => unknown,
    options: {
      readonly renderId: string;
      readonly manifest?: (moduleUrl: string) => {
        readonly js: readonly string[];
        readonly css: readonly string[];
      };
      readonly onHead?: (html: string) => void;
      readonly onError: (
        error: unknown,
        context: { readonly kind?: string; readonly handling?: string; readonly boundary?: string },
      ) => void;
    },
  ) => { readonly pipe: (writable: { write(chunk: string): void; end(): void }) => void };
  readonly generateHydrationScript: () => string;
  readonly createRequestEvent: (
    request: Request,
    init: { readonly locals: Record<PropertyKey, unknown> },
  ) => { readonly locals: Readonly<Record<PropertyKey, unknown>> };
  readonly provideRequestEvent: <T>(event: unknown, run: () => T) => T;
  readonly getOwner: () => { readonly id?: string } | null;
  /**
   * Whether the caller's owner belongs to a render and is not under `<NoHydration>`. Router's
   * `query()` writes a read's value for hydration only when this holds at the read.
   */
  readonly isHydratable: () => boolean;
  readonly omit: (props: object, hidden: (key: string | symbol) => boolean) => unknown;
  readonly runWithOwner: <T>(owner: unknown, run: () => T) => T;
  readonly Hydration: (props: { readonly id: string; readonly children: unknown }) => unknown;
  readonly createRoot: <T>(run: (dispose: () => void) => T) => T;
  /** `@solidjs/web`'s server `ssr`: one argument is markup written as is. */
  readonly ssr: (markup: string) => unknown;
  readonly sharedConfig: {
    readonly context?: {
      readonly async?: boolean;
      readonly serialize?: (key: string, value: unknown) => void;
      /** A response-window hold; the returned release lets the response end (Solid's `hold`). */
      readonly hold?: () => () => void;
    };
  };
}

const SOLID_RUNTIME_FIELDS = [
  "createComponent",
  "Loading",
  "Errored",
  "Show",
  "createSignal",
  "clientOnly",
  "frameTransformDirectResult",
  "renderServerComponent",
  "renderToStream",
  "generateHydrationScript",
  "createRequestEvent",
  "provideRequestEvent",
  "getOwner",
  "isHydratable",
  "omit",
  "runWithOwner",
  "Hydration",
  "createRoot",
  "ssr",
] as const;

/**
 * Select the adapter's Solid surface from the worker's shared server runtime namespace
 * (`solid-js`, `@solidjs/web` and `@solidjs/web/storage` of one bundle).
 */
export function uiRenderSolidRuntimeOfV1(
  namespace: Readonly<Record<string, unknown>>,
): UiRenderSolidRuntimeV1 {
  const selected: Record<string, unknown> = {};
  for (const field of SOLID_RUNTIME_FIELDS) {
    if (typeof namespace[field] !== "function") throw planFault(`solid-runtime:${field}`);
    selected[field] = namespace[field];
  }
  const sharedConfig = namespace.sharedConfig;
  if (sharedConfig === null || typeof sharedConfig !== "object")
    throw planFault("solid-runtime:sharedConfig");
  selected.sharedConfig = sharedConfig;
  return Object.freeze(selected) as unknown as UiRenderSolidRuntimeV1;
}

export interface UiRenderBoundaryV1 {
  readonly declarationSlot: string;
  readonly siteId: string;
}

export interface UiRenderHydrationV1 {
  readonly renderId: string;
  readonly clientOnlySlots: readonly string[];
  readonly derivedRegions: readonly UiRenderBoundaryV1[];
}

/** Structurally identical to the host bootstrap diagnostic. */
export interface UiRenderDiagnosticV1 {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly repairId: string;
  readonly params: Readonly<Record<string, string | number>>;
}

export interface UiRenderReadCallV1 {
  readonly serverReferenceId: string;
  readonly args: readonly unknown[];
  /** Router cache key of a managed query read; absent for a generic server read. */
  readonly queryKey?: string;
}

/** The host's native invocation envelope, byte-identical to the HTTP `/_server` response. */
export interface UiRenderReadResultV1 {
  readonly status: number;
  readonly headers: readonly (readonly [string, string])[];
  readonly body: Uint8Array;
}

/** Facts the host needs with the shell, before any document byte is released. */
export interface UiRenderShellFactsV1 {
  /** Matched leaf route id, one of the plan's `routeIds`; null for an entry without a Router. */
  readonly routeId: string | null;
  /** Solid's `generateHydrationScript()`; the host admits exactly its known bytes. */
  readonly hydrationScript: string;
  /**
   * Solid's head markup for this render (`onHead`): its asset links and the head tags the page
   * registered (`useHead`, `@solidjs/meta`), the title as one inline script that sets the
   * document's title. The host writes it into the document's `<head>`; empty when there is none.
   */
  readonly headHtml: string;
}

/**
 * Where the render's bytes go as Solid writes them (progressive release). `shell` receives
 * Solid's first write, the native synchronous shell, exactly once; `chunk` receives each later
 * write verbatim (streamed fragments and their data scripts). Either may throw to refuse more
 * bytes (a document byte bound); the render then stops.
 */
export interface UiRenderSinkV1 {
  /**
   * `observation`: the SSR evidence table whose rows this write first names;
   * present only when the request names an attempt and the write minted evidence.
   */
  shell(html: string, facts: UiRenderShellFactsV1, observation?: SsrEvidenceTableV1): void;
  chunk(html: string, observation?: SsrEvidenceTableV1): void;
}

export interface UiRenderRequestV1 {
  readonly url: string;
  readonly hydration: UiRenderHydrationV1;
  /** Aborted when the host cancels: the render is abandoned and its owners are disposed. */
  readonly signal?: AbortSignal;
  /**
   * The render deadline: after the shell, the render is abandoned and ends `deadline`, listing the
   * sections still pending. Before the shell it is a cancellation; the host answers with the
   * failure document itself.
   */
  readonly deadline?: AbortSignal;
  readonly sink: UiRenderSinkV1;
  /**
   * The evidence attempt of this document (its bootstrap attempt id) when it records server
   * observation evidence. Absent: no attribute and no table (tracking off).
   */
  readonly observation?: { readonly attempt: string };
  read(call: UiRenderReadCallV1): Promise<UiRenderReadResultV1>;
}

/**
 * One server route level: the host-derived args Router passes that level. The level renders
 * under its own Frame address `uiRouteLevelFrameAddressV1`, never under the entry root.
 */
export interface UiFrameRouteLevelTargetV1 {
  readonly kind: "route-level";
  readonly routeId: string;
  readonly params: Readonly<Record<string, string>>;
  readonly search?: unknown;
}

export interface UiFrameRenderRequestV1 {
  readonly url: string;
  readonly target:
    | { readonly kind: "entry" }
    | { readonly kind: "region"; readonly occurrence: UiOccurrenceV1 }
    | UiFrameRouteLevelTargetV1;
  readonly frameId: string;
  readonly version: number;
  readonly signal: AbortSignal;
  readonly deadline: AbortSignal;
  /** `observation`: the SSR evidence table whose rows this record first names. */
  readonly emit: { record(nativeRecord: unknown, observation?: SsrEvidenceTableV1): Promise<void> };
  /**
   * The evidence attempt of this region delivery (its delivery id). Absent: no attribute and no
   * table, as for a cacheable region artifact, whose bytes outlive any one delivery.
   */
  readonly observation?: { readonly attempt: string };
  read(call: UiRenderReadCallV1): Promise<UiRenderReadResultV1>;
}

export type UiFrameRenderOutcomeV1 =
  | { readonly kind: "complete" | "cancelled" | "deadline" }
  | {
      readonly kind: "refused";
      readonly reason: "invalid-target" | "invalid-frame" | "worker-failed" | "sink-failed";
    };

/**
 * One failed fragment the browser recovers at its boundary: Solid's boundary id (`onError`
 * `ctx.boundary`, the id the browser reads from `_$HY.r["<id>_fr"]`), the plan region it belongs to
 * and the original failure.
 */
export interface UiRenderFailedFragmentV1 {
  readonly hydrationId: string;
  readonly boundary: UiRenderBoundaryV1;
  readonly diagnostic: UiRenderDiagnosticV1;
}

export interface UiRenderHandledErrorV1 {
  readonly boundary: UiRenderBoundaryV1 | null;
  readonly diagnostic: UiRenderDiagnosticV1;
}

/**
 * A section still pending when the render deadline abandoned the render; the browser fails it at
 * its boundary and recovers it.
 */
export interface UiRenderPendingFragmentV1 {
  readonly hydrationId: string;
  readonly boundary: UiRenderBoundaryV1;
}

/**
 * Before the shell was released: `unmatched`, `refused` or `failed` (served as the failure
 * document or the client-render fallback).
 * After it: `complete` (a non-authority fault in a delayed section is one of its failed fragments),
 * `refused-after-shell` (an authority refusal or an image, module or execution
 * authority failure; nothing after the stop point was written), `deadline` (the render deadline expired) or
 * `incomplete` (the sink refused further bytes).
 */
export type UiRenderOutcomeV1 =
  | { readonly kind: "unmatched" }
  | {
      readonly kind: "complete";
      readonly failedFragments: readonly UiRenderFailedFragmentV1[];
      /** Authored error owners that rendered their fallback; reported, never recovered. */
      readonly handledErrors: readonly UiRenderHandledErrorV1[];
    }
  | {
      readonly kind: "refused";
      readonly diagnostic: UiRenderDiagnosticV1;
      readonly boundary: UiRenderBoundaryV1 | null;
    }
  | {
      readonly kind: "failed";
      readonly eligible: boolean;
      readonly diagnostic: UiRenderDiagnosticV1;
    }
  | {
      readonly kind: "refused-after-shell";
      /** Failures already observed before the refusal; these do not authorize recovery. */
      readonly failedFragments: readonly UiRenderFailedFragmentV1[];
      readonly handledErrors: readonly UiRenderHandledErrorV1[];
      readonly diagnostic: UiRenderDiagnosticV1;
      readonly boundary: UiRenderBoundaryV1 | null;
    }
  | {
      readonly kind: "deadline";
      readonly failedFragments: readonly UiRenderFailedFragmentV1[];
      readonly handledErrors: readonly UiRenderHandledErrorV1[];
      readonly pendingFragments: readonly UiRenderPendingFragmentV1[];
    }
  | { readonly kind: "incomplete"; readonly diagnostic: UiRenderDiagnosticV1 };

export interface UiRenderInstallationV1 {
  render(request: UiRenderRequestV1): Promise<UiRenderOutcomeV1>;
  refreshFrame(request: UiFrameRenderRequestV1): Promise<UiFrameRenderOutcomeV1>;
  /**
   * Level args: each named route's declared `search` schema output for `url`, as Router derives
   * a server route's search (`serverRouteArgs`): the raw query when the schema reports issues.
   * Undefined when a route declares no synchronous Standard Schema or an output is not JSON data.
   */
  levelSearch(
    url: string,
    routeIds: readonly string[],
  ): Readonly<Record<string, unknown>> | undefined;
  /** Dispose the module-scope roots; called when the install is dropped. */
  dispose(): void;
}

type ClientModuleInitializer = (context: Record<string, unknown>) => void;

interface RenderFault {
  readonly diagnostic: UiRenderDiagnosticV1;
  readonly ownerId: string | null;
}

interface RenderState {
  /** This render's explicit context scope (see {@link RenderScope}). */
  readonly scope: RenderScope;
  readonly read: UiRenderRequestV1["read"];
  /** Native slot proxy exists only inside the server-owned Frame root. */
  frameSlots?: Record<string, (props: Record<string, unknown>) => unknown>;
  frameClientProps?: Record<string, (props: Record<string, unknown>) => unknown>;
  readonly frameEntityKeys: Map<string, Set<string>>;
  /**
   * Levelled document: one native Frame per server route level, keyed by the owner id of its
   * server-owned root. A slot crossing belongs to the innermost Frame whose owner encloses it.
   */
  levelFrames?: Map<string, DocumentFrame>;
  readonly refusals: RenderFault[];
  /** Record a read-path fault or refusal where it is raised; the render stops at once. */
  fault: (fault: RenderFault) => void;
  /**
   * Each failed server-function call of this render, with the owner id where it was raised (null
   * when only Solid's report named it). Solid reports such an error once, as `thrown`, so the report
   * of the boundary it later reaches never follows; the render places it by where it landed.
   */
  readonly thrown: Map<unknown, string | null>;
  /** Record a failed server-function call; one that fails the render stops it at once. */
  noteThrown: (error: unknown, ownerId: string | null) => void;
  /**
   * The generated Helm root's boundary met an error no authored owner caught.
   * Solid's server boundary would contain it and complete the render, so the render fails here
   * exactly as when that error escaped an unwrapped entry.
   */
  rootFault: (error: unknown) => void;
  /** Authored `Errored` regions that rendered their fallback, by boundary key. */
  readonly erroredFallbacks: Set<string>;
  /** Called when an authored `Errored` renders its fallback (Solid reported its error just before). */
  erroredFallback?: () => void;
  /** The rendered image's page routes: what `karst/catalog` `recordHref` and `listHref` read here. */
  readonly recordRoutes: PageRoutesV1;
  /** What this render's entry recorded with `karst/catalog` `provideApp`; `pageTitle` reads it. */
  app?: unknown;
  /** Owner id observed inside each plan region's children, keyed by that id. */
  readonly regionOwners: Map<
    string,
    UiRenderBoundaryV1 & { readonly kind: UiPlanV1["regions"][number]["kind"] }
  >;
  /** Each checked query read of this render, by Router cache key: value with its paired metadata. */
  readonly pairedReads: Map<string, PairedRead>;
  /** Managed views bound before their query's read landed, by Router cache key. */
  readonly optimisticViews: Map<string, Set<(paired: PairedRead) => void>>;
  /** The render-only optimism driver, present exactly when the image publishes optimistic mappings. */
  readonly optimism: RenderOptimismDriver | undefined;
  /** This render's SSR evidence; absent when the request names no attempt. */
  evidence?: SsrEvidenceRecorderV1;
}

/** One server-owned native Frame of a document: its slot proxy and the client props it renders. */
interface DocumentFrame {
  readonly slots: Record<string, (props: Record<string, unknown>) => unknown>;
  readonly clientProps: Record<string, (props: Record<string, unknown>) => unknown>;
  readonly entityKeys: Map<string, Set<string>>;
}

/** The innermost level Frame enclosing `ownerId` (Solid owner ids extend their parent's, prefix-free). */
function enclosingFrame(
  frames: ReadonlyMap<string, DocumentFrame>,
  ownerId: string | undefined,
): DocumentFrame | undefined {
  if (ownerId === undefined) return undefined;
  let best: { readonly key: string; readonly frame: DocumentFrame } | undefined;
  for (const [key, frame] of frames) {
    if (ownerId.startsWith(key) && (best === undefined || key.length > best.key.length))
      best = { key, frame };
  }
  return best?.frame;
}

type PairedRead = Readonly<{ value: unknown; metadata: QueryResponseMetadataV3 }>;

/** Structural `OptimismDriverV1` of `karst/reactive-data`; this module imports no library code. */
interface RenderOptimismDriver {
  readonly bindView: (
    query: unknown,
    args: () => readonly unknown[],
    options: { readonly key?: string },
    sink: { readonly base: (receipt: Readonly<Record<string, unknown>>) => unknown },
  ) => () => void;
}

const REACTIVE_DATA_PROVIDER = Symbol.for("karst.reactive-data.provider.v1");
const REFRESH_SOURCE = Symbol.for("karst.reactive-data.refresh-source.v1");
const RENDER_PROVIDER = Symbol.for("karst.ui-render.reactive-data-provider.v1");

/**
 * The browser selects managed optimism exactly when the image publishes optimistic mappings
 * (`boot.ts`), and a view's mode fixes its owner tree. A UI render must select the same mode, per
 * render: compose the realm's reactive-data provider once, keeping any refresh driver (the module
 * worker's), with an `optimism` driver that is the current render's.
 */
function installRenderProvider(solid: UiRenderSolidRuntimeV1): void {
  const target = globalThis as Record<PropertyKey, unknown>;
  const previous = target[REACTIVE_DATA_PROVIDER] as Record<PropertyKey, unknown> | undefined;
  if (previous?.[RENDER_PROVIDER] === true) return;
  if (
    previous !== undefined &&
    (previous === null || typeof previous !== "object" || previous.revision !== 1)
  ) {
    throw managedQueryFault("reactive-data-provider-malformed");
  }
  const provider = Object.defineProperties(
    { revision: 1 },
    {
      ...(previous?.refresh === undefined
        ? {}
        : { refresh: { value: previous.refresh, enumerable: true } }),
      optimism: {
        enumerable: true,
        get: () => currentRenderState(solid)?.optimism,
      },
      [RENDER_PROVIDER]: { value: true },
    },
  );
  target[REACTIVE_DATA_PROVIDER] = Object.freeze(provider);
}

/**
 * In a render realm the record-route registry answers per render, with the record routes
 * of the image that render belongs to; several images render concurrently here. The current render
 * is resolved like every other render-scoped read (see {@link RenderScope}), so a server route
 * level, rendered in its own native Frame, reads its document's routes. Outside every render it
 * holds none. A render realm has one Solid, as {@link installRenderProvider} assumes; installing
 * again rebinds the same answer.
 */
function installRecordRouteRegistry(solid: UiRenderSolidRuntimeV1): void {
  Object.defineProperty(recordRoutesRegistryV1(), "current", {
    configurable: true,
    enumerable: true,
    get: () => currentRenderState(solid)?.recordRoutes.records,
  });
  Object.defineProperty(recordRoutesRegistryV1(), "lists", {
    configurable: true,
    enumerable: true,
    get: () => currentRenderState(solid)?.recordRoutes.lists,
  });
}

const APP_RECORD = Symbol.for("karst.app-config.v1");

/**
 * In a render realm the app record of `karst/catalog` (`provideApp`, `pageTitle`; shape
 * `{ revision: 1, current, listeners }`, `catalog/src/solid/app-config.ts`) is per render, as the
 * record-route registry is: `current` reads and writes the current render's state, so one
 * render's app never reaches another render or a later one, and outside every render a write is
 * dropped. A write notifies no listener: a server render is one pass and writes no signal.
 */
function installAppRecord(solid: UiRenderSolidRuntimeV1): void {
  const realm = globalThis as Record<PropertyKey, unknown>;
  const record = (realm[APP_RECORD] ??= { revision: 1 }) as object;
  Object.defineProperties(record, {
    current: {
      configurable: true,
      enumerable: true,
      get: () => currentRenderState(solid)?.app,
      set: (app: unknown) => {
        const state = currentRenderState(solid);
        if (state !== undefined) state.app = app;
      },
    },
    listeners: { configurable: true, enumerable: true, get: () => new Set() },
  });
}

/**
 * The SSR module's publication with its release's server identities decides the mode, as the
 * browser's cold module with its release's carrier does.
 */
function publishesOptimisticMappings(
  publication: unknown,
  identities: NativeServerIdentitiesV1 | undefined,
): boolean {
  if (publication === undefined) return false;
  if (identities === undefined) throw planFault("single-flight-publication");
  return identities.optimisticMappings.length > 0;
}

/**
 * Authority refusals: the render attempted what render
 * authority forbids, a managed action (KST_ACTION_DURING_RENDER) or a write inside a read-only query snapshot
 * (KST_WRITE_IN_QUERY or KST_QUERY_HOST_AUTHORITY_FAILED `query-snapshot-write`). They are `refused`. Every other read-path fault, such as
 * missing read authority (KST_SERVER_TRANSPORT_UNAVAILABLE), a query identity or producer fault (other KST_QUERY_HOST_AUTHORITY_FAILED reasons), a
 * read invariant (KST_SSR_SERVER_READ_FAILED) or any other system-fault host answer (a database refusal such as
 * KST_DATABASE_EXECUTION_FAILED), is a system fault: `failed` with `eligible: false`. Before the shell both end in the
 * failure document; the kind keeps user-fault refusals and system faults apart for reporting.
 * After the shell an authority refusal refuses the document wherever it is raised
 * (`refusesAfterShell`); another fault does only outside every recoverable region (`afterShell`).
 */
export function isUiRenderAuthorityRefusalV1(diagnostic: UiRenderDiagnosticV1): boolean {
  return (
    diagnostic.code === "KST_ACTION_DURING_RENDER" ||
    ((diagnostic.code === "KST_WRITE_IN_QUERY" ||
      diagnostic.code === "KST_QUERY_HOST_AUTHORITY_FAILED") &&
      diagnostic.params.reason === "query-snapshot-write")
  );
}

function boundaryKey(boundary: UiRenderBoundaryV1): string {
  return `${boundary.declarationSlot}\u0000${boundary.siteId}`;
}

/** Plan-derived lowering list; the browser mirrors exactly this list. */
export function uiRenderHydrationOfPlanV1(plan: UiPlanV1, renderId = "t"): UiRenderHydrationV1 {
  const clientOnlySlots = [
    ...new Set(
      plan.sites
        .filter((site) => site.initial === "client-only" && site.client !== null)
        .map((site) => site.client!.declarationSlot),
    ),
  ].sort();
  const regions = new Map<string, UiRenderBoundaryV1>();
  for (const region of plan.regions) {
    if (region.kind !== "derived") continue;
    const boundary = {
      declarationSlot: region.occurrence.declarationSlot,
      siteId: region.occurrence.siteId,
    };
    regions.set(boundaryKey(boundary), boundary);
  }
  const derivedRegions = [...regions.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([, boundary]) => boundary);
  return { renderId, clientOnlySlots, derivedRegions };
}

function sameHydration(left: UiRenderHydrationV1, right: UiRenderHydrationV1): boolean {
  return (
    left.renderId === right.renderId &&
    JSON.stringify(left.clientOnlySlots) === JSON.stringify(right.clientOnlySlots) &&
    JSON.stringify(left.derivedRegions.map(boundaryKey)) ===
      JSON.stringify(right.derivedRegions.map(boundaryKey))
  );
}

function planFault(
  field: string,
): Error & { code: "KST_UI_PLAN_INVALID"; fault: "system"; repair: unknown } {
  return Object.assign(new Error(`KST_UI_PLAN_INVALID: invalid UI plan reference at ${field}`), {
    code: "KST_UI_PLAN_INVALID" as const,
    fault: "system" as const,
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ reason: "reference", field }),
    }),
  });
}

/**
 * An authored read issued where nothing names a live render: after a native `await` with no Solid
 * owner on the stack, on a runtime whose async context does not propagate,
 * or after its render was released.
 * The authored code's fault; the client render can recover it.
 */
function readOutsideRender(): Error & {
  code: typeof UI_RENDER_FAILED_CODE;
  fault: "user";
  repair: unknown;
} {
  return Object.assign(
    new Error(
      `${UI_RENDER_FAILED_CODE}: a server read ran outside its UI render (after an await with no Solid owner)`,
    ),
    {
      code: UI_RENDER_FAILED_CODE,
      fault: "user" as const,
      repair: Object.freeze({
        id: "fix-ssr-render",
        params: Object.freeze({ reason: "read-outside-render" }),
      }),
    },
  );
}

function managedQueryFault(reason: string): Error & { code: "KST_QUERY_CAPABILITY_INVALID" } {
  return Object.assign(
    new Error(`KST_QUERY_CAPABILITY_INVALID: managed Router query capability refused: ${reason}`),
    {
      code: "KST_QUERY_CAPABILITY_INVALID" as const,
      fault: "system" as const,
      repair: Object.freeze({ id: "report-system-fault", params: Object.freeze({ reason }) }),
    },
  );
}

function renderFailed(reason: string): UiRenderDiagnosticV1 {
  return Object.freeze({
    code: UI_RENDER_FAILED_CODE,
    fault: "user",
    repairId: "fix-ssr-render",
    params: Object.freeze({ reason }),
  });
}

function ownParams(value: unknown): Readonly<Record<string, string | number>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return Object.freeze({});
  const params: Record<string, string | number> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === "string" || (typeof entry === "number" && Number.isFinite(entry)))
      params[key] = entry;
  }
  return Object.freeze(params);
}

/** A coded Karst fault keeps its code and repair; anything else is an uncoded authored failure. */
export function uiRenderDiagnosticOfV1(
  error: unknown,
  uncodedReason = "uncaught",
): UiRenderDiagnosticV1 {
  if (error !== null && typeof error === "object") {
    const record = error as {
      readonly code?: unknown;
      readonly fault?: unknown;
      readonly repair?: unknown;
      readonly repairId?: unknown;
      readonly params?: unknown;
    };
    if (typeof record.code === "string" && /^KST_[A-Z0-9_]+$/u.test(record.code)) {
      const repair =
        record.repair !== null && typeof record.repair === "object"
          ? (record.repair as { readonly id?: unknown; readonly params?: unknown })
          : undefined;
      return Object.freeze({
        code: record.code,
        fault: record.fault === "user" ? "user" : "system",
        repairId:
          typeof repair?.id === "string"
            ? repair.id
            : typeof record.repairId === "string"
              ? record.repairId
              : "report-system-fault",
        params: ownParams(repair?.params ?? record.params),
      });
    }
  }
  return renderFailed(uncodedReason);
}

function headerOf(result: UiRenderReadResultV1, name: string): string | undefined {
  const lower = name.toLowerCase();
  return result.headers.find(([key]) => key.toLowerCase() === lower)?.[1];
}

/** The host's coded error envelope; an error answer without a Karst code is a read invariant. */
function codedReadFault(body: unknown, status: number): Error {
  const record = body !== null && typeof body === "object" ? (body as Record<string, unknown>) : {};
  if (typeof record.code !== "string" || !/^KST_[A-Z0-9_]+$/u.test(record.code)) {
    return renderReadInvariant("read-response-malformed");
  }
  return Object.assign(new Error(`${record.code}: server read refused during UI rendering`), {
    code: record.code,
    fault: record.fault === "user" ? "user" : "system",
    status,
    ...(record.repair === undefined ? {} : { repair: record.repair }),
  });
}

function decodeBody(result: UiRenderReadResultV1): unknown {
  if (headerOf(result, "x-karst-unit-result") === "1" || result.body.byteLength === 0)
    return undefined;
  const decoded = decodeTransportJson(
    new TextDecoder("utf-8", { fatal: true }).decode(result.body),
    headerOf(result, TRANSPORT_CODEC_HEADER),
  );
  if (!decoded.ok) throw renderReadInvariant("read-response-malformed");
  return decoded.value;
}

/**
 * Explicit per-render context (no `AsyncLocalStorage`).
 *
 * Problem: native Solid keeps the active render's hydration context in the module-global
 * `sharedConfig.context`, and some of its async re-entries read that global without setting it
 * first. For example a memo that met a pending dependency re-runs from a promise callback under
 * its own owner only, and Router's `query` then serializes through the global. With two renders
 * in one Worker, render A's re-run would serialize into render B's document. Solid's request
 * event (`getRequestEvent`) has the same shape: natively it is an `AsyncLocalStorage`; in the
 * browser module executor it is a synchronous store that is empty in every continuation.
 *
 * Solution: each render owns one {@link RenderScope}, bound to the root owner of its tree. Solid
 * re-establishes the owner on every async re-entry it schedules, so the current owner names the
 * render explicitly on every runtime, whether or not async context propagates.
 * `sharedConfig.context` becomes an accessor over the current render's scope, and the scope's
 * root context carries the render's request event (Solid's own `sharedConfig.context.event`
 * fallback), answering only under that render's owners. Outside every owner (a continuation of
 * a native `await` in authored code) the render is the one Solid's request-event store names.
 * Where that store does not propagate (the browser), nothing is named there: a Karst read
 * fails as an authored fault (KST_SSR_RENDER_FAILED `read-outside-render`, recoverable by the client render
 * before the shell) and Router's request lookup throws, failing the section, rather than either
 * reading another render. The vendored Solid server runs its own owner-less work (a `Loading`
 * boundary's resume after a native `await`) under the boundary's owner and passes the render's
 * error policy explicitly (`@karst/solid-kernel` change set).
 */
interface RenderScope {
  /** The render's current Solid context: its root context, or a boundary's while one runs. */
  context: unknown;
  /** The render's root context (`failRender`, the request-event carrier); unset for module scope. */
  root?: object;
  state?: RenderState;
  /** The render's request-event locals (the Router action guard's refusal sink). */
  locals?: Readonly<Record<PropertyKey, unknown>>;
  /** Set when the render settled and its scope was cleared ({@link releaseRenderScope}). */
  released?: true;
  /**
   * The render's pending streamed fragments: each key Solid registers, until its completion is
   * written (the render deadline lists the sections still pending when it abandons the render).
   */
  readonly fragments?: Set<string>;
  /** Each fragment Solid kept as a failed fragment, with its error, by key. */
  readonly failed?: Map<string, unknown>;
}

/** The structural part of a vendored Solid server owner the scope lookup reads. */
interface SolidOwnerShape {
  _context?: unknown;
  readonly _parent?: SolidOwnerShape | null;
}

/**
 * Render scopes by the owner context record their tree inherits. A bound owner receives a fresh
 * record (as Solid's `setContext` does), so a record never belongs to two renders; a
 * server-component barrier starts a fresh record, which the lookup binds on first use.
 * `UNBOUND_RECORDS` holds the records bound owners had before: Solid's shared default record of
 * every parentless owner among them. Owners created before the binding keep such a record, so it
 * is never bound by a lookup.
 */
const SCOPES_BY_RECORD = new WeakMap<object, RenderScope>();
const UNBOUND_RECORDS = new WeakSet<object>();
const SOLID_REQUEST_CONTEXT = Symbol.for("solid.RequestContext");
const INSTALLED_ACCESSORS = new WeakSet<object>();
/** Every render's root Solid context; a boundary's context derives from one by prototype. */
const RENDER_CONTEXTS = new WeakSet<object>();

function isRenderContext(value: unknown): boolean {
  for (
    let current = value;
    current !== null && typeof current === "object";
    current = Object.getPrototypeOf(current)
  ) {
    if (RENDER_CONTEXTS.has(current)) return true;
  }
  return false;
}
const TRACKED_CONTEXTS = new WeakSet<object>();

function ownerRecord(owner: SolidOwnerShape): object {
  const record = owner._context;
  if (record === null || typeof record !== "object") throw planFault("solid-runtime:owner-context");
  return record;
}

/** Bind `scope` to `owner` and every owner created below it. */
function bindRenderScope(owner: unknown, scope: RenderScope): void {
  if (owner === null || typeof owner !== "object") throw planFault("solid-runtime:render-owner");
  const shape = owner as SolidOwnerShape;
  const unbound = ownerRecord(shape);
  UNBOUND_RECORDS.add(unbound);
  const record = { ...unbound };
  shape._context = record;
  SCOPES_BY_RECORD.set(record, scope);
}

function scopeOfOwner(owner: SolidOwnerShape): RenderScope | undefined {
  const start = ownerRecord(owner);
  const known = SCOPES_BY_RECORD.get(start);
  if (known !== undefined) return known;
  for (let current = owner._parent; current; current = current._parent) {
    const scope = SCOPES_BY_RECORD.get(ownerRecord(current));
    if (scope !== undefined) {
      if (!UNBOUND_RECORDS.has(start)) SCOPES_BY_RECORD.set(start, scope);
      return scope;
    }
  }
  return undefined;
}

/**
 * The render the current Solid owner belongs to. Where the owner tree names none (no owner, or
 * Solid's own entry code before the render binds), the render Solid's request store names.
 */
function currentRenderScope(solid: UiRenderSolidRuntimeV1): RenderScope | undefined {
  const owner = solid.getOwner() as SolidOwnerShape | null;
  const bound = owner === null ? undefined : scopeOfOwner(owner);
  if (bound !== undefined) return bound;
  const store = (globalThis as Record<PropertyKey, unknown>)[SOLID_REQUEST_CONTEXT] as
    | { getStore?: () => unknown }
    | undefined;
  const event =
    typeof store?.getStore === "function"
      ? (store.getStore() as { readonly locals?: Record<PropertyKey, unknown> } | undefined)
      : undefined;
  return (event?.locals?.[UI_RENDER_STATE] as RenderState | undefined)?.scope;
}

/** The current render's state, resolved explicitly (see {@link RenderScope}). */
function currentRenderState(solid: UiRenderSolidRuntimeV1): RenderState | undefined {
  return currentRenderScope(solid)?.state;
}

/**
 * Make `sharedConfig.context` an accessor over the current render scope. Outside every render
 * it is Solid's plain global slot, which never answers with a render's context: Solid assigns a
 * render's context there from code with no owner, and that value would otherwise reach the next
 * owner-less reader, whichever render it serves.
 */
function installRenderContextAccessor(solid: UiRenderSolidRuntimeV1): void {
  const sharedConfig = solid.sharedConfig as object;
  if (INSTALLED_ACCESSORS.has(sharedConfig)) return;
  let outside = (sharedConfig as { context?: unknown }).context;
  Object.defineProperty(sharedConfig, "context", {
    configurable: true,
    enumerable: true,
    get() {
      const scope = currentRenderScope(solid);
      if (scope !== undefined) return scope.context;
      return isRenderContext(outside) ? undefined : outside;
    },
    set(value: unknown) {
      const scope = currentRenderScope(solid);
      if (scope === undefined) {
        outside = value;
        return;
      }
      scope.context = value;
      if (scope.fragments !== undefined) trackFragments(value, scope.fragments, scope.failed);
    },
  });
  INSTALLED_ACCESSORS.add(sharedConfig);
}

/** Renders entered and not yet released in this realm (the Router action guard reads it). */
let activeRenders = 0;

/**
 * Bind a render to the root owner of its tree, called synchronously inside Solid's render entry:
 * Solid has just created the render's root context, so the current context is that root. With
 * `nested` false the current owner must be that root (the render's own `createRoot`); a Frame
 * render's callback runs below Solid's frame owners, and its entry ran with no owner, so the top
 * of its owner chain is the root Solid created for it. The root context carries the render's
 * request event for Solid's `getRequestEvent` fallback, answered only under this render's owners.
 */
function enterRenderScope(
  solid: UiRenderSolidRuntimeV1,
  scope: RenderScope,
  event: { readonly locals: Readonly<Record<PropertyKey, unknown>> },
  nested: boolean,
): void {
  let root = solid.getOwner() as SolidOwnerShape | null;
  if (root === null || (!nested && root._parent)) throw planFault("solid-runtime:render-owner");
  while (root._parent) root = root._parent;
  if (scope.released === true) throw planFault("solid-runtime:released-render");
  if (scope.root !== undefined) {
    // A re-run of the render's root callback under a new tree: bind that tree too.
    bindRenderScope(root, scope);
    return;
  }
  // Solid set its root context either into this scope (the request store named the render while
  // the entry ran) or into the plain slot; read before binding, the accessor returns the latter.
  const unbound = solid.sharedConfig.context;
  bindRenderScope(root, scope);
  const context = (scope.context ?? unbound) as object | undefined;
  if (context === null || typeof context !== "object")
    throw planFault("solid-runtime:render-context");
  scope.context = context;
  scope.root = context;
  scope.locals = event.locals;
  RENDER_CONTEXTS.add(context);
  activeRenders += 1;
  if (scope.fragments !== undefined) trackFragments(context, scope.fragments, scope.failed);
  Object.defineProperty(context, "event", {
    configurable: true,
    get: () => (scope.released !== true && currentRenderScope(solid) === scope ? event : undefined),
  });
}

/**
 * Clear a settled render's scope once Solid has torn it down: owners Solid pools keep the scope
 * reachable, but no longer its state or contexts, and a late read fails (KST_SSR_RENDER_FAILED
 * `read-outside-render`).
 */
function releaseRenderScope(scope: RenderScope): void {
  if (scope.released === true) return;
  scope.released = true;
  if (scope.root !== undefined) activeRenders -= 1;
  scope.context = undefined;
  scope.root = undefined;
  scope.state = undefined;
  scope.locals = undefined;
}

/**
 * The Router action guard's view of the current render (`UI_RENDER_ROUTER_ENTRY_SOURCE`), kept on
 * the Solid instance's `sharedConfig`: the render's request locals, resolved through its scope,
 * and whether any render is active.
 */
const UI_RENDER_GUARD = Symbol.for("karst.ui-render.guard.v1");

function installRenderGuard(solid: UiRenderSolidRuntimeV1): void {
  // On the Solid instance the Router entry imports: a realm can hold several images' Solid.
  const sharedConfig = solid.sharedConfig as Record<PropertyKey, unknown>;
  if (sharedConfig[UI_RENDER_GUARD] !== undefined) return;
  Object.defineProperty(sharedConfig, UI_RENDER_GUARD, {
    value: Object.freeze({
      locals: () => currentRenderScope(solid)?.locals,
      active: () => activeRenders > 0,
    }),
  });
}

type RegisterFragment = (
  key: string,
  options?: unknown,
) => (value: unknown, error: unknown) => unknown;

/**
 * Wrap the render context's internal `registerFragment` (Solid's `Loading` reads it from the
 * context at call time) so the render knows which fragments are still pending. A failed fragment
 * abandons its nested fragments without completing them, so they leave the set with it.
 */
function trackFragments(
  context: unknown,
  fragments: Set<string>,
  failed: Map<string, unknown> | undefined,
): void {
  if (context === null || typeof context !== "object" || TRACKED_CONTEXTS.has(context)) return;
  const record = context as { registerFragment?: unknown };
  const register = record.registerFragment;
  if (typeof register !== "function") return;
  TRACKED_CONTEXTS.add(context);
  record.registerFragment = function (this: unknown, key: string, options?: unknown) {
    const done = (register as RegisterFragment).call(this, key, options);
    fragments.add(key);
    return (value: unknown, error: unknown) => {
      fragments.delete(key);
      if (error) {
        failed?.set(key, error);
        for (const nested of Array.from(fragments))
          if (nested.startsWith(key)) fragments.delete(nested);
      }
      return done(value, error);
    };
  };
}

/** Marker a stopped render passes to Solid's `failRender`; its own `onError` report is ignored. */
const RENDER_STOP: Error = Object.freeze(
  Object.assign(new Error("UI render stopped"), { name: "UiRenderStopped" }),
);

function renderReadInvariant(reason: string): Error {
  return Object.assign(
    new Error(`${UI_RENDER_READ_INVARIANT_CODE}: UI render read invariant failed: ${reason}`),
    {
      code: UI_RENDER_READ_INVARIANT_CODE,
      fault: "system" as const,
      repair: Object.freeze({ id: "report-system-fault", params: Object.freeze({ reason }) }),
    },
  );
}

function moduleScopeRead(serverReferenceId: string): Error {
  return Object.assign(
    new Error(`${UI_RENDER_MODULE_SCOPE_READ_CODE}: server read during UI module-scope evaluation`),
    {
      code: UI_RENDER_MODULE_SCOPE_READ_CODE,
      fault: "user" as const,
      repair: Object.freeze({
        id: "move-read-into-component",
        params: Object.freeze({ referenceId: serverReferenceId }),
      }),
    },
  );
}

/**
 * Install one emitted SSR module. The initializer runs once; every binder it receives is
 * request-independent and resolves the active render through the request event, because the
 * emitted module stores bound references on module-level objects shared by concurrent renders.
 */
export function installUiRenderModuleV1(input: {
  readonly solid: UiRenderSolidRuntimeV1;
  readonly plan: UiPlanV1;
  readonly initialize: ClientModuleInitializer;
  /** The SSR module's `_$nativeSingleFlightPublication` export, when it has one. */
  readonly publication?: unknown;
  /**
   * The image's server identity table (`nativeServerIdentitiesV1` of its admitted native data),
   * which the host sends with the plan; required with a publication or a bound server stub. The
   * module's stubs name callables by callable key and queries by query id; the render binders
   * read their reference ids from this table.
   */
  readonly serverIdentities?: NativeServerIdentitiesV1;
  /** Source-owned lazy identities and their exact admitted browser chunk closures. */
  readonly assets?: unknown;
  /**
   * The image's own `@solidjs/router` instance (the one its UI modules import). A server route
   * level renders under a Router created from it, so Router context is that of the SSR render.
   */
  readonly router?: UiRenderRouterV1;
  /**
   * The image's sealed native route tree. With it a document whose route is levelled
   * (`uiLevelledRouteChainV1`) renders one native Frame per server level instead of the root Frame.
   */
  readonly nativeRouter?: NativeRouterOutput;
}): UiRenderInstallationV1 {
  const { solid, plan } = input;
  const assets = input.assets;
  if (
    assets !== undefined &&
    (assets === null ||
      typeof assets !== "object" ||
      Array.isArray(assets) ||
      Object.values(assets).some(
        (urls) =>
          !Array.isArray(urls) ||
          urls.length === 0 ||
          urls.some((url: unknown) => typeof url !== "string"),
      ))
  )
    throw planFault("lazy-assets");
  const manifest = (id: string) => {
    const js =
      assets === undefined || !Object.hasOwn(assets, id)
        ? undefined
        : (Reflect.get(assets, id) as readonly string[]);
    if (js === undefined) throw planFault(`lazy-asset:${id}`);
    return { js, css: [] };
  };
  installRenderContextAccessor(solid);
  installRenderGuard(solid);
  installRecordRouteRegistry(solid);
  installAppRecord(solid);
  const recordRoutes: PageRoutesV1 =
    input.nativeRouter === undefined
      ? Object.freeze({
          records: new Map<string, readonly string[]>(),
          lists: new Map<string, readonly string[]>(),
        })
      : pageRoutesOfRouterV1(input.nativeRouter);
  const optimistic = publishesOptimisticMappings(input.publication, input.serverIdentities);
  if (optimistic) installRenderProvider(solid);
  const hydration = uiRenderHydrationOfPlanV1(plan);
  const clientOnlySlots = new Set(hydration.clientOnlySlots);
  const derived = new Set(hydration.derivedRegions.map(boundaryKey));
  const regionsByOccurrence = new Map(
    plan.regions.map((region) => [boundaryKey(region.occurrence), region]),
  );
  const slotsByOccurrence = new Map(plan.slots.map((slot) => [boundaryKey(slot.occurrence), slot]));
  const definitions = new Map<string, unknown>();
  const scopes = new Map<string, unknown>();
  const siteOwners = new Map<object, string>();
  const refSlots = new WeakMap<object, string>();
  /** SSR observation evidence of this installation's renders. */
  const observation = new SsrObservationV1(
    () => currentRenderState(solid)?.evidence,
    () => solid.getOwner()?.id ?? undefined,
    solid.omit,
  );
  /** Start recording `state`'s evidence for `attempt`; the returned function ends it. */
  const recordEvidence = (
    state: RenderState,
    attempt: { readonly attempt: string } | undefined,
    rootParent: null | "unavailable" = null,
  ): (() => void) => {
    if (attempt === undefined) return () => undefined;
    state.evidence = new SsrEvidenceRecorderV1(attempt.attempt, rootParent);
    observation.activate(true);
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      observation.activate(false);
    };
  };
  /** This install's reference id per callable key and identities per query id; empty without a table. */
  const callableReferences = new Map(
    (input.serverIdentities?.callables ?? []).map(
      (row) => [row.callableKey, row.serverReferenceId] as const,
    ),
  );
  const queryIdentities = new Map(
    (input.serverIdentities?.queries ?? []).map((row) => [row.queryId, row] as const),
  );
  /** Router's public query per admitted query id, correlated when module scope evaluates. */
  const correlatedQueries = new Map<string, PublicQuery>();
  const correlatedPlans = new Map<PublicQuery, NativeQueryPlan>();

  const stateOf = (): RenderState => {
    const state = currentRenderState(solid);
    if (state === undefined) throw readOutsideRender();
    return state;
  };

  /**
   * Render-only managed optimism: it delivers this render's paired read of the view's query as the
   * view's base and nothing else. It installs no dispatch listener, so SSR creates no prediction,
   * and it allocates no owner (the browser driver's own effect is hydration-transparent). A view
   * bound after its read landed is seeded while binding; an earlier one receives the read as it
   * lands and queues its publication before the query's value reaches the Router, so the view's
   * pending hole re-pulls with its base.
   */
  const renderOptimism: RenderOptimismDriver = Object.freeze({
    bindView(
      query: unknown,
      args: () => readonly unknown[],
      _options: { readonly key?: string },
      sink: { readonly base: (receipt: Readonly<Record<string, unknown>>) => unknown },
    ) {
      // As in the browser, the view's query is a correlated public query wrapped by withLiveRefresh.
      const queryPlan = correlatedPlans.get(query as PublicQuery);
      if (
        queryPlan === undefined ||
        typeof Reflect.get(query as PublicQuery, REFRESH_SOURCE) !== "function"
      ) {
        throw managedQueryFault("unmanaged-optimistic-view-query");
      }
      const state = stateOf();
      const current = Object.freeze([...args()]);
      const encoded = encodeTransportTuple(current);
      if (!encoded.ok) throw managedQueryFault("native-query-arguments-invalid");
      const queryKey = (query as PublicQuery).keyFor(...current);
      const deliver = (paired: PairedRead): void => {
        const { metadata } = paired;
        // A render read sends no coverage roster, so its evidence is empty.
        if (
          metadata.sourceServerReferenceId !== queryPlan.sourceServerReferenceId ||
          metadata.encodedArguments !== encoded.encoded ||
          (metadata.coverage !== null && metadata.coverage.rows.length > 0)
        ) {
          state.fault({
            diagnostic: uiRenderDiagnosticOfV1(managedQueryFault("optimistic-view-read-mismatch")),
            ownerId: null,
          });
          return;
        }
        sink.base(
          Object.freeze({
            value: paired.value,
            head: metadata.head,
            rosterRevision: 1,
            roster: Object.freeze([]),
            coverage: metadata.coverage === null ? null : Object.freeze([]),
            ...(metadata.coverageFault === undefined
              ? {}
              : { coverageFault: metadata.coverageFault }),
          }),
        );
      };
      const landed = state.pairedReads.get(queryKey);
      if (landed !== undefined) {
        deliver(landed);
        return () => undefined;
      }
      const waiting =
        state.optimisticViews.get(queryKey) ?? new Set<(paired: PairedRead) => void>();
      state.optimisticViews.set(queryKey, waiting);
      waiting.add(deliver);
      return () => {
        waiting.delete(deliver);
      };
    },
  });

  const recordRegionOwner = (region: UiPlanV1["regions"][number]): void => {
    const id = solid.getOwner()?.id;
    const state = currentRenderState(solid);
    if (id === undefined || state === undefined || state.regionOwners.has(id)) return;
    state.regionOwners.set(
      id,
      Object.freeze({
        declarationSlot: region.occurrence.declarationSlot,
        siteId: region.occurrence.siteId,
        kind: region.kind,
      }),
    );
  };

  /** Keep every authored prop descriptor (getters stay lazy); replace only `children`. */
  const withRecordedChildren = (
    props: Record<string, unknown>,
    region: UiPlanV1["regions"][number],
    children: () => unknown,
  ): Record<string, unknown> =>
    Object.defineProperties(
      {},
      {
        ...Object.getOwnPropertyDescriptors(props),
        children: {
          enumerable: true,
          configurable: true,
          get() {
            recordRegionOwner(region);
            return children();
          },
        },
        // Solid's `Errored` reads its fallback only when it catches: the error owner of a failure whose
        // boundary report Solid suppressed (a thrown server-function error) is found through it.
        ...(region.kind === "Errored"
          ? {
              fallback: {
                enumerable: true,
                configurable: true,
                get() {
                  const state = currentRenderState(solid);
                  state?.erroredFallbacks.add(boundaryKey(region.occurrence));
                  state?.erroredFallback?.();
                  return props.fallback;
                },
              },
            }
          : {}),
      },
    );

  /** Depth of module-scope evaluation; a read there would be cached across requests. */
  let moduleScopeDepth = 0;
  /** Roots owning each evaluated module scope; they live until the install is dropped. */
  const scopeRoots: (() => void)[] = [];
  /**
   * Module scope belongs to the installation, not to the render that first touches it: evaluate it
   * with no owner and no hydration context, so it neither consumes that render's hydration keys nor
   * keeps its owner or serializer.
   */
  const evaluateModuleScope = (body: () => unknown): unknown =>
    solid.runWithOwner(null, () =>
      solid.createRoot((dispose) => {
        // A scope of its own with no context: no render's context reaches module scope, also from
        // its later async work.
        bindRenderScope(solid.getOwner(), { context: undefined });
        scopeRoots.push(dispose);
        return body();
      }),
    );
  const componentRefs = new Map<string, (props: unknown) => unknown>();
  const plainCalls = new Map<string, (...args: unknown[]) => unknown>();
  const useRefs = new Map<string, (props: unknown) => unknown>();
  /** Module scopes whose evaluation is on the stack. */
  const openingScopes = new Set<string>();
  const ref = (id: string, mode?: "call" | "load" | "use"): unknown => {
    if (mode === "load" && !definitions.has(id)) return () => () => undefined;
    if (mode === "use") {
      // A module-scope unit's JSX head: a written use with no `_$at` site, so its row is unproven.
      let use = useRefs.get(id);
      if (use === undefined) {
        const component = ref(id) as (props: unknown) => unknown;
        useRefs.set(
          id,
          (use = (props: unknown) =>
            observation.withUse(observation.unprovenUse(), () => component(props))),
        );
      }
      return use;
    }
    if (mode === "call") {
      // A direct call of a component: the body as a plain function, no placement.
      let call = plainCalls.get(id);
      if (call === undefined) {
        plainCalls.set(
          id,
          (call = function (this: unknown, ...args: unknown[]): unknown {
            const body = definitions.get(id);
            if (typeof body !== "function") throw planFault(`definition:${id}`);
            // The caller chooses the prototype, including a replacement on the handle or a subclass.
            if (new.target !== undefined) return Reflect.construct(body, args, new.target);
            return body.apply(this, args);
          }),
        );
        // Arity follows the definition. Native instanceof reads the handle's current prototype.
        const definition = () => {
          const body = definitions.get(id);
          return typeof body === "function" ? body : undefined;
        };
        // Start with the definition's prototype; authored code may mutate or replace it.
        call.prototype = definition()?.prototype;
        Object.defineProperties(call, {
          length: { get: () => definition()?.length ?? 0, configurable: true },
        });
      }
      return call;
    }
    if (id.endsWith("#<module-scope>")) {
      return () => () => {
        if (!scopes.has(id)) {
          const body = definitions.get(id);
          if (typeof body !== "function") throw planFault(`module-scope:${id}`);
          // Reached again from its own evaluation: two scopes that read each other.
          if (openingScopes.has(id)) return unfinishedModuleScope(id, openingScopes);
          openingScopes.add(id);
          moduleScopeDepth += 1;
          try {
            scopes.set(id, evaluateModuleScope(body as () => unknown));
          } finally {
            moduleScopeDepth -= 1;
            openingScopes.delete(id);
          }
        }
        return scopes.get(id);
      };
    }
    // One value per slot, as on the client: authored code compares and extends it.
    const known = componentRefs.get(id);
    if (known !== undefined) return known;
    const component = (props: unknown): unknown => {
      const body = definitions.get(id);
      if (typeof body !== "function") throw planFault(`definition:${id}`);
      return observation.body(body, () => (body as (props: unknown) => unknown)(props), component);
    };
    refSlots.set(component, id);
    componentRefs.set(id, component);
    showSlotDefinitionMembers(component, () => definitions.get(id));
    return component;
  };

  const at = (component: unknown, site: object, _kind: string): unknown => {
    if (typeof component !== "function") return component;
    const slot = refSlots.get(component);
    // A project component's body takes the use; a package's first root element carries it.
    const project = slot !== undefined;
    const inner: unknown =
      slot !== undefined && clientOnlySlots.has(slot)
        ? solid.clientOnly(() => Promise.reject(planFault(`client-only:${slot}`)))
        : component;
    return (props: Record<string, unknown> = {}) => {
      // SSR evidence: the use this call opens, with its lexical parent instance.
      const use = observation.useAt(site);
      // `_$at` may run at registration, before `_$sites`: resolve the occurrence at render.
      const owner = siteOwners.get(site);
      const siteId = (site as { readonly id?: unknown }).id;
      const occurrence =
        owner === undefined || typeof siteId !== "string"
          ? undefined
          : { declarationSlot: owner, siteId };
      const region =
        occurrence === undefined ? undefined : regionsByOccurrence.get(boundaryKey(occurrence));
      const slot =
        occurrence === undefined ? undefined : slotsByOccurrence.get(boundaryKey(occurrence));
      const active = currentRenderState(solid);
      const frame: DocumentFrame | undefined =
        active?.levelFrames !== undefined
          ? enclosingFrame(active.levelFrames, solid.getOwner()?.id)
          : active?.frameSlots === undefined
            ? undefined
            : {
                slots: active.frameSlots,
                clientProps: active.frameClientProps!,
                entityKeys: active.frameEntityKeys,
              };
      if (slot !== undefined && active !== undefined && frame !== undefined) {
        const address = uiNativeSlotAddressV1(slot);
        const allowed = new Set(slot.inputs.map((input) => input.name));
        for (const name of Object.keys(props)) {
          if (!allowed.has(name)) throw planFault(`frame-slot-input:${name}`);
        }
        let key = address;
        let readEntityInput: (() => unknown) | undefined;
        if (slot.key === "entity") {
          const selector = slot.entityKey;
          if (selector === undefined) throw planFault("frame-slot-key");
          const entityKeyOf = (input: unknown): string => {
            let value = input;
            for (const part of selector.path) {
              if (value === null || typeof value !== "object" || !Object.hasOwn(value, part)) {
                throw planFault("frame-slot-key");
              }
              value = Reflect.get(value, part);
            }
            if (
              typeof value !== "string" &&
              !(typeof value === "number" && Number.isFinite(value))
            ) {
              throw planFault("frame-slot-key");
            }
            return `${typeof value === "string" ? "s" : "n"}:${value}`;
          };
          key = entityKeyOf(props[selector.input]);
          // The native Frame serializer may read this getter after `$key` is chosen.
          // A changing row cannot be published under the predecessor row's identity.
          readEntityInput = () => {
            const value = props[selector.input];
            if (entityKeyOf(value) !== key) throw planFault("frame-slot-key");
            return value;
          };
          const seen = frame.entityKeys.get(address) ?? new Set<string>();
          if (seen.has(key)) throw planFault("frame-slot-duplicate-key");
          seen.add(key);
          frame.entityKeys.set(address, seen);
        }
        const descriptors: PropertyDescriptorMap = { $key: { value: key, enumerable: true } };
        for (const input of slot.inputs) {
          const descriptor = Object.getOwnPropertyDescriptor(props, input.name);
          if (descriptor === undefined) throw planFault(`frame-slot-input:${input.name}`);
          descriptors[input.name] =
            readEntityInput !== undefined && input.name === slot.entityKey?.input
              ? {
                  get: readEntityInput,
                  enumerable: descriptor.enumerable,
                  configurable: descriptor.configurable,
                }
              : descriptor;
        }
        if (active.frameClientProps !== undefined || active.levelFrames !== undefined) {
          // Native document slots render after the server-owned component has returned. The
          // Frame root's captured owner predates nested providers such as Router; retain the
          // crossing's owner so an island can read the same context during initial SSR.
          const owner = solid.getOwner();
          frame.clientProps[address] = (resolved) => {
            const slotOwner = solid.getOwner();
            if (slotOwner?.id === undefined) throw planFault("frame-slot-hydration-owner");
            return solid.runWithOwner(owner, () =>
              solid.Hydration({
                id: slotOwner.id!,
                get children() {
                  return observation.withUse(use, () => solid.createComponent(inner, resolved));
                },
              }),
            );
          };
        }
        return frame.slots[address]!(Object.defineProperties({}, descriptors));
      }
      if (
        region !== undefined &&
        (component === solid.Loading || component === solid.Errored) &&
        region.kind === (component === solid.Loading ? "Loading" : "Errored")
      ) {
        return solid.createComponent(
          inner,
          withRecordedChildren(props, region, () => props.children),
        );
      }
      if (region?.kind === "derived" && derived.has(boundaryKey(region.occurrence))) {
        return solid.createComponent(
          solid.Loading,
          withRecordedChildren({}, region, () =>
            project
              ? observation.withUse(use, () => solid.createComponent(inner, props))
              : observation.packageOutput(solid.createComponent(inner, props), use),
          ),
        );
      }
      return project
        ? observation.withUse(use, () => solid.createComponent(inner, props))
        : observation.packageOutput(solid.createComponent(inner, props), use);
    };
  };

  const readQuery = (
    plan: NativeQueryPlan,
    publicQuery: PublicQuery,
    args: readonly unknown[],
  ): Promise<unknown> => {
    if (moduleScopeDepth > 0) throw moduleScopeRead(plan.sourceServerReferenceId);
    const state = stateOf();
    const queryKey = publicQuery.keyFor(...args);
    if (typeof queryKey !== "string" || !queryKey.startsWith(plan.routerKey)) {
      throw managedQueryFault("native-query-key-mismatch");
    }
    // Captured synchronously: the source runs inside the render phase that owns this serializer.
    const context = solid.sharedConfig.context;
    const owner = solid.getOwner();
    const ownerId = owner?.id ?? null;
    // Router's `query()` calls this function only on a cache miss but writes the value on every
    // hydratable read (rc.15 `isHydratable`: an owner, not under `<NoHydration>`), so a later
    // hydratable cache hit can ship the value of a non-hydratable first read. The metadata is
    // therefore written on every read that has a serializer; only a hydratable read requires one.
    // Metadata without a value is dropped by the client; a value without metadata is refetched.
    const hydratable = solid.isHydratable();
    // Solid closes the serializer once the last fragment resolves and drops a key written after
    // that, while a promise already serialized under `queryKey` still streams its value. Without a
    // hold, a read that settles after the shell ships its value without metadata and the browser
    // refetches it. The hold gates only the end of the response.
    const release = context?.async === true ? context.hold?.() : undefined;
    const read = readThrough(
      state,
      { serverReferenceId: plan.sourceServerReferenceId, args, queryKey },
      ownerId,
      (result) => {
        const failed =
          headerOf(result, "x-server-function-error") === "true" || result.status >= 400;
        let body: unknown;
        try {
          body = decodeBody(result);
        } catch {
          throw recordReadFault(state, renderReadInvariant("read-response-malformed"), ownerId);
        }
        if (failed) throw recordReadFault(state, codedReadFault(body, result.status), ownerId);
        if (
          headerOf(result, "x-karst-query-envelope") !== "3" ||
          body === null ||
          typeof body !== "object" ||
          Array.isArray(body) ||
          !Object.hasOwn(body, "value") ||
          !Object.hasOwn(body, "karstQuery")
        ) {
          throw recordReadFault(state, managedQueryFault("native-query-envelope-missing"), ownerId);
        }
        const value = (body as { readonly value: unknown }).value;
        const encodedArguments = encodeTransportTuple(args);
        if (!encodedArguments.ok) {
          throw recordReadFault(
            state,
            managedQueryFault("native-query-arguments-invalid"),
            ownerId,
          );
        }
        const metadata = validateQueryResponseMetadataV3(
          (body as { readonly karstQuery: unknown }).karstQuery,
          {
            queryKey,
            sourceServerReferenceId: plan.sourceServerReferenceId,
            encodedArguments: encodedArguments.encoded,
            payload: value,
          },
        );
        if (
          metadata === undefined ||
          metadata.binding !== headerOf(result, "x-karst-query-binding")
        ) {
          throw recordReadFault(state, managedQueryFault("native-query-metadata-invalid"), ownerId);
        }
        const serializer = context?.async === true && typeof context.serialize === "function";
        if (!serializer && hydratable) {
          throw recordReadFault(
            state,
            managedQueryFault("hydration-serializer-unavailable"),
            ownerId,
          );
        }
        // The Router serializes the value under `queryKey`; its paired metadata rides beside it.
        // Under the read's owner: the renderer's `serialize` reads `sharedConfig.context`, and this
        // continuation has no owner of its own (see RenderScope).
        if (serializer) {
          solid.runWithOwner(owner, () =>
            context.serialize!(UI_RENDER_QUERY_METADATA_PREFIX + queryKey, metadata),
          );
        }
        const paired = Object.freeze({ value, metadata });
        state.pairedReads.set(queryKey, paired);
        const waiting = state.optimisticViews.get(queryKey);
        state.optimisticViews.delete(queryKey);
        for (const deliver of waiting ?? []) deliver(paired);
        return value;
      },
    );
    if (release !== undefined) read.then(release, release);
    return read;
  };

  /**
   * Record a failed host read where it is raised. Before the shell a read-path code or any
   * system-fault answer (for example a database fault, KST_DATABASE_EXECUTION_FAILED) is never recoverable by a client
   * render. After it only authority is; any other fault is thrown on to its section, which
   * fails at its boundary and is recovered by the browser. A user-fault answer is the authored
   * query's own failure and stays with its authored error owner. Every failed read is also a failed
   * server-function call, placed by where it lands, so a failure that authored code catches is
   * still reported.
   */
  const recordReadFault = <E>(state: RenderState, error: E, ownerId: string | null): E => {
    const diagnostic = uiRenderDiagnosticOfV1(error);
    const coded = diagnostic.code !== UI_RENDER_FAILED_CODE;
    if (READ_FAULT_CODES.has(diagnostic.code) || (coded && diagnostic.fault === "system")) {
      state.fault({ diagnostic, ownerId });
    }
    state.noteThrown(error, ownerId);
    return error;
  };
  /**
   * A host read whose coded rejection (for example a lost binding) is recorded where it is raised.
   * `settle` reads the answer in the same reaction, so the read costs one microtask turn here.
   */
  const readThrough = <T>(
    state: RenderState,
    call: UiRenderReadCallV1,
    ownerId: string | null,
    settle: (result: UiRenderReadResultV1) => T,
  ): Promise<T> =>
    state.read(call).then(settle, (error: unknown) => {
      throw recordReadFault(state, error, ownerId);
    });

  const context: Record<string, unknown> = {
    _$createTransportQuery: createTransportQuery,
    _$define(id: string, body: unknown) {
      definitions.set(id, body);
      const handle = componentRefs.get(id);
      if (handle !== undefined) showSlotDefinitionMembers(handle, () => definitions.get(id));
      const call = plainCalls.get(id);
      const prototype =
        typeof body === "function" ? (body as { prototype?: unknown }).prototype : undefined;
      if (call !== undefined) call.prototype = prototype;
    },
    _$ref: ref,
    // The browser's route seam (`mountRouteLevel`): a Router's route level marks its body a route
    // level in the evidence. Like the browser's, its wrapper memos are transparent, so they take
    // no hydration id.
    _$route: (level: object, _route: string, mount: () => unknown) =>
      observation.route(level, mount),
    // The browser's Router wrapper, so server and browser owners agree. The page is written only
    // into a server-owned entry's root Frame: a whole-root document never renders an unmatched path.
    _$notFound: (
      router: Parameters<typeof nativeRouterNotFoundV1>[0],
      deps: NativeRouterNotFoundDepsV1,
    ) =>
      nativeRouterNotFoundV1(router, deps, (pathname) =>
        solid.ssr(nativeRouterNotFoundHtmlV1(pathname)),
      ),
    _$at: at,
    _$track: observation.table.bind(observation),
    _$sites(slot: string, table: Record<string, object>) {
      for (const row of Object.values(table)) siteOwners.set(row, slot);
    },
    _$origin(_slot: string, _id: string, pair: unknown) {
      return pair;
    },
    _$namespace() {
      /* the emitted render runtime keeps its own namespace table */
    },
    _$import() {
      throw planFault("server-dynamic-import");
    },
    // The generated Helm root. Solid's server `Errored` keeps an error its
    // fallback rethrows, so a rethrow cannot fail the render. The render fails through its own
    // state instead, as it would had the error escaped an unwrapped entry, and the boundary's
    // fallback renders nothing. Outside a render nothing is contained.
    [GENERATED_ROOT_FAULT_PORT]: (error: unknown) => {
      const state = currentRenderState(solid);
      if (state === undefined) return false;
      state.rootFault(error);
      return true;
    },
    // The server side of the library's `ClientOnlyAfterHydration` (`runtime/client-only.ts` under
    // Solid's server build): the same signal and `Show`, never ready, so only the fallback renders
    // and a hydrating browser claims the same owners.
    [GENERATED_ROOT_CLIENT_ONLY]: (props: {
      readonly fallback?: unknown;
      readonly children?: unknown;
    }) => {
      const [ready] = solid.createSignal(false);
      return solid.createComponent(solid.Show, {
        get when() {
          return ready();
        },
        get fallback() {
          return props.fallback;
        },
        get children() {
          return props.children;
        },
      });
    },
    [UI_RENDER_READ_BINDER_KEY](binding: unknown) {
      const callableKey = (binding as { readonly callableKey?: unknown } | null)?.callableKey;
      const serverReferenceId =
        typeof callableKey === "string" ? callableReferences.get(callableKey) : undefined;
      if (serverReferenceId === undefined) throw ADMITTED_SERVER_OPERATION_BINDER_REFUSAL;
      return (...args: unknown[]) => {
        if (moduleScopeDepth > 0) throw moduleScopeRead(serverReferenceId);
        const state = stateOf();
        const ownerId = solid.getOwner()?.id ?? null;
        return readThrough(state, { serverReferenceId, args }, ownerId, (result) => {
          let body: unknown;
          try {
            body = decodeBody(result);
          } catch {
            throw recordReadFault(state, renderReadInvariant("read-response-malformed"), ownerId);
          }
          if (headerOf(result, "x-server-function-error") === "true" || result.status >= 400) {
            throw recordReadFault(state, codedReadFault(body, result.status), ownerId);
          }
          return body;
        });
      };
    },
    [NATIVE_ROUTER_QUERY_BINDER](value: unknown) {
      const plan = nativeQueryPlan(value, callableReferences, queryIdentities);
      return (publicQuery: unknown) => {
        if (
          typeof publicQuery !== "function" ||
          (publicQuery as Partial<PublicQuery>).key !== plan.routerKey ||
          typeof (publicQuery as Partial<PublicQuery>).keyFor !== "function"
        ) {
          throw managedQueryFault("native-query-correlation-mismatch");
        }
        const correlated = correlatedQueries.get(plan.queryId);
        if (correlated !== undefined && correlated !== publicQuery) {
          throw managedQueryFault("native-query-correlation-mismatch");
        }
        correlatedQueries.set(plan.queryId, publicQuery as PublicQuery);
        correlatedPlans.set(publicQuery as PublicQuery, plan);
        return (...args: unknown[]) => readQuery(plan, publicQuery as PublicQuery, args);
      };
    },
    [MANAGED_QUERY_READ_BINDER](plans: unknown) {
      if (!Array.isArray(plans)) throw managedQueryFault("malformed-managed-query");
      return plans.map((row: unknown) => {
        const queryId = (row as { readonly admission?: { readonly queryId?: unknown } } | null)
          ?.admission?.queryId;
        if (typeof queryId !== "string") throw managedQueryFault("malformed-managed-query");
        // The managed read replaces the authored `query(...)` call; on the server it is exactly that
        // Router query, so Router's cache, serialization and hydration adoption stay native.
        return () =>
          (...args: unknown[]) => {
            const publicQuery = correlatedQueries.get(queryId);
            if (publicQuery === undefined) throw managedQueryFault("missing-capability");
            return publicQuery(...args);
          };
      });
    },
  };

  input.initialize(context);
  const entrySlot = plan.entry.server.declarationSlot;
  if (!definitions.has(entrySlot)) throw planFault(`entry:${entrySlot}`);
  /**
   * The routed entry (generated Router root, authored Router owner, or authored entry) whose
   * `match`, `routes` and `config` route the render. The generated Helm root wraps it and
   * carries none of them; the server root names the entry reference it wraps.
   */
  const renderedSlot = !entrySlot.endsWith(`#${HELM_ROOT_SLOT_NAME}`)
    ? entrySlot
    : refSlots.get(
        (
          definitions.get(entrySlot) as { readonly [HELM_ROOT_ROUTED_ENTRY]?: unknown } | undefined
        )?.[HELM_ROOT_ROUTED_ENTRY] as object,
      );
  // A file-routes Router is rendered by the authored entry: the image's publication names that
  // entry, and only exactly that entry routes through the published Router.
  const published = input.publication as
    | { readonly routerSlot?: unknown; readonly renderedBy?: unknown }
    | null
    | undefined;
  const routedSlot =
    published?.renderedBy === undefined
      ? renderedSlot
      : published.renderedBy === renderedSlot && typeof published.routerSlot === "string"
        ? published.routerSlot
        : undefined;
  if (routedSlot === undefined || !definitions.has(routedSlot))
    throw planFault(`entry:${entrySlot}`);
  // A routed plan renders only through its entry's Router: without `match` every render would
  // complete with no route (`routeId` null, no levelled routing).
  if (
    plan.routeIds.length > 0 &&
    typeof (definitions.get(routedSlot) as { readonly match?: unknown } | undefined)?.match !==
      "function"
  ) {
    throw planFault("route-match");
  }
  /**
   * An admitted server route level: its component's server declaration and its Frame
   * address. The level's args must name exactly its declared contract: matched params only, and
   * search exactly when its route declares a schema.
   */
  const routeLevelOf = (
    target: UiFrameRouteLevelTargetV1,
  ): { readonly slot: string; readonly address: string } | undefined => {
    const route = plan.routes?.find((row) => row.routeId === target.routeId);
    if (route === undefined || route.render !== "server" || route.component === null)
      return undefined;
    const component = uiPlanSiteKeyV1(route.component);
    const site = plan.sites.find(
      (row) => row.placement === "server" && uiPlanSiteKeyV1(row.site) === component,
    );
    const slot = site?.server?.declarationSlot;
    if (slot === undefined || !definitions.has(slot)) return undefined;
    if (route.search !== Object.hasOwn(target, "search")) return undefined;
    const params = target.params;
    if (
      params === null ||
      typeof params !== "object" ||
      Object.entries(params).some(
        ([name, value]) => typeof value !== "string" || !route.params.includes(name),
      )
    ) {
      return undefined;
    }
    let address: string;
    try {
      address = uiRouteLevelFrameAddressV1({
        frameId: uiRouteLevelFrameIdV1(target.routeId),
        params,
        ...(Object.hasOwn(target, "search") ? { search: target.search } : {}),
      });
    } catch {
      return undefined;
    }
    return { slot, address };
  };

  /**
   * The Router one server route level renders in: the image's own Router over the admitted
   * route tree with only components substituted, so Router context inside the level (`useParams`,
   * `useSearchParams`, `useLocation`, `query()`, islands) is that of the SSR render. An ancestor is
   * a pure outlet pass-through, the target is its authored component with the outlet bound to
   * `children` (the level Frame's `children` slot), and every other route renders nothing; no
   * other route's component or `preload` runs. Created inside the level's server component, as
   * native server components read only context provided within them. Undefined when the tree or
   * Router is unavailable.
   */
  const levelRouterOf = (routeId: string, children: () => unknown): unknown => {
    const entry = definitions.get(routedSlot) as
      | { readonly routes?: unknown; readonly config?: { readonly base?: unknown } }
      | undefined;
    if (input.router === undefined || entry === undefined) return undefined;
    const tree = routeLevelTree(
      entry.routes,
      routeId,
      (native) => (routeProps: Record<string, unknown>) =>
        solid.createComponent(
          native,
          Object.defineProperties(
            {},
            {
              params: { enumerable: true, get: () => routeProps.params },
              location: { enumerable: true, get: () => routeProps.location },
              data: { enumerable: true, get: () => routeProps.data },
              children: { enumerable: true, get: children },
            },
          ),
        ),
    );
    if (tree === undefined) return undefined;
    const base = entry.config?.base;
    let router: unknown;
    try {
      router = input.router.createRouter(
        typeof base === "string" ? { routes: tree, base } : { routes: tree },
      );
    } catch {
      return undefined;
    }
    return typeof router === "function" ? router : undefined;
  };

  return Object.freeze({
    dispose(): void {
      for (const dispose of scopeRoots.splice(0)) dispose();
      scopes.clear();
    },
    levelSearch(
      url: string,
      routeIds: readonly string[],
    ): Readonly<Record<string, unknown>> | undefined {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        return undefined;
      }
      const routes = (definitions.get(routedSlot) as { readonly routes?: unknown } | undefined)
        ?.routes;
      const values: Record<string, unknown> = {};
      for (const routeId of routeIds) {
        const search = routeSearchOf(routes, routeId, parsed);
        if (search === undefined) return undefined;
        values[routeId] = search.value;
      }
      return Object.freeze(values);
    },
    async render(request: UiRenderRequestV1): Promise<UiRenderOutcomeV1> {
      if (!sameHydration(request.hydration, hydration)) {
        return {
          kind: "failed",
          eligible: false,
          diagnostic: uiRenderDiagnosticOfV1(planFault("hydration")),
        };
      }
      const url = new URL(request.url);
      const entry = definitions.get(routedSlot) as { match?: unknown } | undefined;
      let routeId: string | null = null;
      if (typeof entry?.match === "function") {
        let matches: unknown;
        try {
          matches = (entry.match as (path: string) => unknown)(url.pathname);
        } catch (error) {
          return {
            kind: "failed",
            eligible: true,
            diagnostic: uiRenderDiagnosticOfV1(error, "route-match"),
          };
        }
        if (!Array.isArray(matches)) {
          return {
            kind: "failed",
            eligible: false,
            diagnostic: uiRenderDiagnosticOfV1(planFault("route-match")),
          };
        }
        // A whole-root document renders an unmatched path in the browser (`csr`). A server-owned
        // entry has no client root to do that: its root Frame renders the entry, whose Router
        // shows the default page, under no route (`routeId` null).
        if (matches.length === 0) {
          if (plan.entry.client !== null) return { kind: "unmatched" };
        } else {
          const leaf = matches[matches.length - 1] as {
            readonly info?: { readonly _$karstRouteId?: unknown };
          };
          const id = leaf.info?._$karstRouteId;
          if (typeof id !== "string" || !plan.routeIds.includes(id)) {
            return {
              kind: "failed",
              eligible: false,
              diagnostic: uiRenderDiagnosticOfV1(planFault("route-id")),
            };
          }
          routeId = id;
        }
      }

      const scope: RenderScope = { context: undefined, fragments: new Set(), failed: new Map() };
      const state: RenderState = {
        scope,
        read: request.read,
        refusals: [],
        fault: () => undefined,
        regionOwners: new Map(),
        frameEntityKeys: new Map(),
        pairedReads: new Map(),
        optimisticViews: new Map(),
        optimism: optimistic ? renderOptimism : undefined,
        thrown: new Map(),
        noteThrown: () => undefined,
        rootFault: () => undefined,
        erroredFallbacks: new Set(),
        recordRoutes,
      };
      scope.state = state;
      if (plan.entry.client === null) state.frameClientProps = {};
      /**
       * Levelled document (the rule host and browser share): each server level of the bootstrap
       * chain renders in its own native Frame, `data-fid` `uiRouteLevelFrameIdV1(routeId)`, inside
       * the image's own Router; no root Frame. A level's outlet is that Frame's `children` slot, so
       * the next level (server, client or outlet) renders natively in the document there.
       */
      let levelledRouter: unknown;
      // Levelling replaces only the island root Frame: a whole-root document (client entry) has no Frame.
      const chain =
        routeId === null || input.nativeRouter === undefined || plan.entry.client !== null
          ? null
          : uiLevelledRouteChainV1(plan, input.nativeRouter, routeId);
      if (chain !== null) {
        const servers = new Set(
          chain.filter((level) => level.render === "server").map((level) => level.routeId),
        );
        const frames = new Map<string, DocumentFrame>();
        const outer = entry as
          | { readonly routes?: unknown; readonly config?: { readonly base?: unknown } }
          | undefined;
        // Outside the Frames the chain renders natively; each server level is a Frame host whose
        // `children` slot is this Router's outlet (the next level, rendered outside the Frame).
        const tree =
          input.router === undefined
            ? undefined
            : levelledDocumentTree(
                outer?.routes,
                servers,
                (_native, id) => (routeProps: Record<string, unknown>) => {
                  const clientProps: DocumentFrame["clientProps"] = {
                    children: () => routeProps.children,
                  };
                  const frame = solid.frameTransformDirectResult(
                    (slots: Record<string, unknown>) => {
                      const ownerId = solid.getOwner()?.id;
                      if (ownerId === undefined) throw planFault("level-frame-owner");
                      frames.set(ownerId, {
                        slots: slots as DocumentFrame["slots"],
                        clientProps,
                        entityKeys: new Map(),
                      });
                      // The same level Router a later delivery of this level renders in.
                      const level = levelRouterOf(id, () => slots.children);
                      if (level === undefined) throw planFault("levelled-route-tree");
                      return solid.createComponent(level, {});
                    },
                    { id: uiRouteLevelFrameIdV1(id), args: [] },
                  );
                  return solid.createComponent(frame, clientProps);
                },
              );
        const base = outer?.config?.base;
        try {
          levelledRouter =
            tree === undefined
              ? undefined
              : input.router!.createRouter(
                  typeof base === "string" ? { routes: tree, base } : { routes: tree },
                );
        } catch {
          levelledRouter = undefined;
        }
        if (typeof levelledRouter !== "function") {
          return {
            kind: "failed",
            eligible: false,
            diagnostic: uiRenderDiagnosticOfV1(planFault("levelled-route-tree")),
          };
        }
        state.frameClientProps = undefined;
        state.levelFrames = frames;
      }
      /**
       * One reported failure: where Solid met it (`boundary` is Solid's owner or fragment id) or, for
       * a thrown server-function error that no fragment kept, the authored error owner that caught it.
       */
      type Row = {
        readonly error: unknown;
        readonly handling: string;
        readonly boundary: string | null;
        readonly owner?: UiRenderBoundaryV1 | null;
      };
      type Classified =
        | Extract<UiRenderOutcomeV1, { readonly kind: "refused" | "failed" }>
        | {
            readonly kind: "complete";
            readonly failedFragments: readonly UiRenderFailedFragmentV1[];
            readonly handledErrors: readonly UiRenderHandledErrorV1[];
          };
      const events: Row[] = [];
      /** The error the generated Helm root's boundary caught (`state.rootFault`). */
      let rootFailure: { readonly error: unknown } | undefined;
      /** The shell reached the sink: every later outcome is a post-shell outcome. */
      let forwarded = false;
      /** No further byte reaches the sink and the outcome is fixed. */
      let stopped = false;
      let settle!: (outcome: UiRenderOutcomeV1) => void;
      const settled = new Promise<UiRenderOutcomeV1>((resolveOutcome) => {
        settle = resolveOutcome;
      });
      void settled.then(recordEvidence(state, request.observation));

      const boundaryOf = (
        id: string | null,
        kinds: ReadonlySet<string>,
      ): UiRenderBoundaryV1 | null => {
        if (id === null) return null;
        let best: { readonly key: string; readonly boundary: UiRenderBoundaryV1 } | undefined;
        for (const [ownerId, region] of state.regionOwners) {
          if (!kinds.has(region.kind) || !ownerId.startsWith(id)) continue;
          if (best === undefined || ownerId.length < best.key.length) {
            best = {
              key: ownerId,
              boundary: { declarationSlot: region.declarationSlot, siteId: region.siteId },
            };
          }
        }
        return best?.boundary ?? null;
      };
      /** Nearest region of `kinds` enclosing an owner (a raise site) that `admit` accepts. */
      const enclosing = (
        ownerId: string | null,
        kinds: ReadonlySet<string>,
        admit: (region: UiRenderBoundaryV1) => boolean = () => true,
      ): UiRenderBoundaryV1 | null => {
        if (ownerId === null) return null;
        let best: { readonly key: string; readonly boundary: UiRenderBoundaryV1 } | undefined;
        for (const [regionOwner, region] of state.regionOwners) {
          if (!kinds.has(region.kind) || !ownerId.startsWith(regionOwner) || !admit(region))
            continue;
          if (best === undefined || regionOwner.length > best.key.length) {
            best = {
              key: regionOwner,
              boundary: { declarationSlot: region.declarationSlot, siteId: region.siteId },
            };
          }
        }
        return best?.boundary ?? null;
      };

      /**
       * Whether a fault fails the render even inside its section: before the shell every
       * ineligible code; after it only an authority refusal or failure.
       */
      const ineligible = (diagnostic: UiRenderDiagnosticV1): boolean =>
        forwarded ? refusesAfterShell(diagnostic) : INELIGIBLE_CODES.has(diagnostic.code);
      /**
       * Failed server-function calls that no boundary report named, placed by where they landed:
       * one row per fragment the error failed, except one inside another failed fragment,
       * which the document no longer holds. Otherwise the error was caught, by an authored
       * `Errored` (its error owner: the nearest one enclosing the raise site that rendered its
       * fallback) or by authored code (no error owner).
       */
      const thrownRows = (deadline = false): Row[] => {
        const rows: Row[] = [];
        const failed = Array.from(scope.failed!.keys());
        const outermost = (key: string) =>
          !failed.some((outer) => outer !== key && key.startsWith(outer));
        for (const [error, ownerId] of state.thrown) {
          if (events.some((row) => row.error === error)) continue;
          const keys = failed.filter((key) => scope.failed!.get(key) === error);
          if (keys.length === 0) {
            const owner = enclosing(ownerId, ERROR_OWNERS, (region) =>
              state.erroredFallbacks.has(boundaryKey(region)),
            );
            // A thrown read is not known to be handled while its section still waits (for
            // example, an async finally). A deadline after the shell fails that section with its original
            // diagnostic.
            const pending =
              ownerId === null || owner !== null
                ? undefined
                : Array.from(scope.fragments!)
                    .filter((key) => ownerId.startsWith(key))
                    .sort((left, right) => left.length - right.length)[0];
            rows.push(
              pending === undefined
                ? { error, handling: "fallback", boundary: null, owner }
                : { error, handling: deadline ? "client" : "pending", boundary: pending },
            );
          }
          for (const key of keys)
            if (outermost(key)) rows.push({ error, handling: "client", boundary: key });
        }
        return rows;
      };
      /** The classification of everything recorded so far (after the shell, only authority). */
      const classify = (deadline = false): Classified => {
        const thrown = thrownRows(deadline);
        // 1. A recorded read-path fault wins, even when an authored owner caught it: an
        // authority refusal is `refused`; a system fault is an ineligible failure. After the shell
        // only authority is recorded (`state.fault`).
        const recorded = state.refusals[0];
        if (recorded !== undefined) {
          return isUiRenderAuthorityRefusalV1(recorded.diagnostic)
            ? {
                kind: "refused",
                diagnostic: recorded.diagnostic,
                boundary: enclosing(recorded.ownerId, RECOVERABLE),
              }
            : { kind: "failed", eligible: false, diagnostic: recorded.diagnostic };
        }
        for (const row of [...events, ...thrown]) {
          const diagnostic = uiRenderDiagnosticOfV1(row.error);
          if (isUiRenderAuthorityRefusalV1(diagnostic)) {
            return {
              kind: "refused",
              diagnostic,
              boundary: row.handling === "client" ? boundaryOf(row.boundary, RECOVERABLE) : null,
            };
          }
          if (READ_FAULT_CODES.has(diagnostic.code) && ineligible(diagnostic))
            return { kind: "failed", eligible: false, diagnostic };
        }
        // 2. Failures outside every recoverable boundary, including one only the generated
        // Helm root's boundary caught.
        const failure =
          events.find((row) => row.handling !== "client" && row.handling !== "fallback") ??
          rootFailure;
        if (failure !== undefined) {
          const diagnostic = uiRenderDiagnosticOfV1(failure.error);
          return { kind: "failed", eligible: !INELIGIBLE_CODES.has(diagnostic.code), diagnostic };
        }
        return sectionErrors([...events, ...thrown]);
      };
      /** Completed section observations survive a later document refusal. */
      const sectionErrors = (rows: readonly Row[], skipUnowned = false): Classified => {
        const failedFragments: UiRenderFailedFragmentV1[] = [];
        const handledErrors: UiRenderHandledErrorV1[] = [];
        for (const row of rows) {
          const diagnostic = uiRenderDiagnosticOfV1(row.error);
          if (ineligible(diagnostic)) return { kind: "failed", eligible: false, diagnostic };
          if (row.handling === "pending") continue;
          if (row.handling === "client") {
            const boundary = boundaryOf(row.boundary, RECOVERABLE);
            if (boundary === null || row.boundary === null) {
              if (skipUnowned) continue;
              return {
                kind: "failed",
                eligible: false,
                diagnostic: uiRenderDiagnosticOfV1(planFault("failed-fragment-boundary")),
              };
            }
            const hydrationId = row.boundary;
            if (!failedFragments.some((known) => known.hydrationId === hydrationId)) {
              failedFragments.push({ hydrationId, boundary, diagnostic });
            }
          } else {
            handledErrors.push({
              boundary:
                row.owner !== undefined ? row.owner : boundaryOf(row.boundary, ERROR_OWNERS),
              diagnostic,
            });
          }
        }
        return { kind: "complete", failedFragments, handledErrors };
      };
      /**
       * The render ended before its shell with no failure report this render heard. Solid failed
       * the shell with an error it had already reported: a thrown server-function error that no
       * boundary kept or caught escaped every boundary (the pre-shell eligibility rules apply).
       */
      const shellFailure = (): Extract<Classified, { readonly kind: "failed" }> => {
        const escaped = thrownRows().find((row) => row.handling !== "client" && row.owner === null);
        const diagnostic =
          escaped === undefined
            ? renderFailed("empty-shell")
            : uiRenderDiagnosticOfV1(escaped.error);
        return { kind: "failed", eligible: !INELIGIBLE_CODES.has(diagnostic.code), diagnostic };
      };
      /**
       * After the shell an authority refusal or failure cannot become the failure document. The render
       * also fails here outside every recoverable boundary, where no section can own the fault.
       */
      const afterShell = (
        classified: Extract<Classified, { readonly kind: "refused" | "failed" }>,
      ): UiRenderOutcomeV1 => {
        const prior = sectionErrors(
          [...events, ...thrownRows()].filter(
            (row) =>
              (row.handling === "client" || row.handling === "fallback") &&
              !refusesAfterShell(uiRenderDiagnosticOfV1(row.error)),
          ),
          true,
        );
        return {
          kind: "refused-after-shell",
          diagnostic: classified.diagnostic,
          boundary: classified.kind === "refused" ? classified.boundary : null,
          failedFragments: prior.kind === "complete" ? prior.failedFragments : [],
          handledErrors: prior.kind === "complete" ? prior.handledErrors : [],
        };
      };
      /**
       * Sections still pending, outermost only (a nested one is inside its parent's template).
       * `undefined` when one lies outside every recoverable region: the browser fails every
       * unsettled section at the terminal, so each must be on the witness, and a section
       * with no plan region cannot be. As for a failed fragment there, the render then fails
       * ineligibly (`failed-fragment-boundary`).
       */
      const pendingFragments = (): UiRenderPendingFragmentV1[] | undefined => {
        const keys = Array.from(scope.fragments!);
        const pending: UiRenderPendingFragmentV1[] = [];
        for (const key of keys) {
          if (keys.some((outer) => outer !== key && key.startsWith(outer))) continue;
          const boundary = boundaryOf(key, RECOVERABLE);
          if (boundary === null) return undefined;
          pending.push({ hydrationId: key, boundary });
        }
        return pending;
      };

      const event = solid.createRequestEvent(new Request(url), {
        locals: {
          [UI_RENDER_STATE]: state,
          [UI_RENDER_REFUSAL_SINK]: (refusal: unknown) => {
            const diagnostic = uiRenderDiagnosticOfV1(refusal);
            if (READ_FAULT_CODES.has(diagnostic.code))
              state.fault({ diagnostic, ownerId: solid.getOwner()?.id ?? null });
          },
        },
      });
      /**
       * Stop synchronously: no later write reaches the sink, and
       * Solid's own render failure then abandons the render from a microtask, disposing every owner
       * so authored cleanups run and no pending section writes again.
       */
      const stop = (outcome: UiRenderOutcomeV1): void => {
        if (stopped) return;
        stopped = true;
        detach();
        settle(outcome);
        queueMicrotask(() =>
          solid.provideRequestEvent(event, () => {
            try {
              (
                scope.root as { readonly failRender?: (error: unknown) => void } | undefined
              )?.failRender?.(RENDER_STOP);
            } catch {
              // The render already ended; nothing is left to abandon.
            } finally {
              releaseRenderScope(scope);
            }
          }),
        );
      };
      /**
       * Every refusal, read fault or ineligible failure stops the render where it is raised; after
       * the shell, only authority and a failure no recoverable region owns do.
       */
      const stopOn = (classified: Classified): void => {
        if (classified.kind === "complete") return;
        stop(forwarded ? afterShell(classified) : classified);
      };
      state.fault = (fault) => {
        // After the shell a system fault is not recorded. The read throws it on to its
        // section, which fails at its boundary (the browser recovers it) or reaches its authored error owner.
        if (forwarded && !refusesAfterShell(fault.diagnostic)) return;
        state.refusals.push(fault);
        if (!stopped) stopOn(classify());
      };
      state.noteThrown = (error, ownerId) => {
        if (state.thrown.get(error) == null) state.thrown.set(error, ownerId);
        // A refusing error stops the render before its section writes a byte.
        if (!stopped) stopOn(classify());
      };
      // Rows before this index were decided: by an authored `Errored` that rendered its fallback,
      // or by an earlier root decision. None can explain a later root fault.
      let rootDecided = 0;
      /** Thrown server-function errors an earlier root decision saw. */
      const rootSeenThrown = new Set<unknown>();
      state.erroredFallback = () => {
        rootDecided = events.length;
      };
      state.rootFault = (error) => {
        // The boundary's fallback receives Solid's sanitized copy. The original is either the
        // `fallback` row Solid reported synchronously before calling it (recorded since the last
        // decision), or a thrown server-function error Solid did not report again: one no
        // boundary kept or authored owner caught, noted since the last decision.
        const reported = state.thrown.has(error)
          ? { error }
          : (events
              .slice(rootDecided)
              .reverse()
              .find((row) => row.handling === "fallback") ??
            thrownRows()
              .reverse()
              .find(
                (row) =>
                  row.handling !== "client" && row.owner === null && !rootSeenThrown.has(row.error),
              ));
        rootDecided = events.length;
        for (const thrown of state.thrown.keys()) rootSeenThrown.add(thrown);
        rootFailure ??= { error: reported?.error ?? error };
        if (!stopped) stopOn(classify());
      };
      const onAbort = (): void =>
        stop({ kind: "failed", eligible: false, diagnostic: renderFailed("cancelled") });
      const onDeadline = (): void => {
        if (!forwarded) {
          // Before the shell the render deadline is the host's failure document; the render is only
          // cancelled.
          onAbort();
          return;
        }
        const classified = classify(true);
        if (classified.kind !== "complete") {
          stop(afterShell(classified));
          return;
        }
        const pending = pendingFragments();
        if (pending === undefined) {
          stop(
            afterShell({
              kind: "failed",
              eligible: false,
              diagnostic: uiRenderDiagnosticOfV1(planFault("failed-fragment-boundary")),
            }),
          );
          return;
        }
        stop({
          kind: "deadline",
          failedFragments: classified.failedFragments,
          handledErrors: classified.handledErrors,
          pendingFragments: pending.filter(
            (row) =>
              !classified.failedFragments.some((failed) => failed.hydrationId === row.hydrationId),
          ),
        });
      };
      request.signal?.addEventListener("abort", onAbort, { once: true });
      request.deadline?.addEventListener("abort", onDeadline, { once: true });
      function detach(): void {
        request.signal?.removeEventListener("abort", onAbort);
        request.deadline?.removeEventListener("abort", onDeadline);
      }

      let headHtml = "";
      const writable = {
        write(payload: string): void {
          if (stopped) return;
          if (!forwarded) {
            // Solid's first write is exactly the shell (`pipe`: write the shell, then flush).
            if (payload.length === 0) return;
            try {
              // This adapter renders a fragment, so Solid finds no document head and hands its
              // head markup to `onHead` before this write; the host writes it into `<head>`.
              const table = state.evidence?.flush();
              request.sink.shell(
                payload,
                { routeId, hydrationScript: solid.generateHydrationScript(), headHtml },
                ...(table === undefined ? [] : [table]),
              );
            } catch (error) {
              const diagnostic = uiRenderDiagnosticOfV1(error, "sink");
              stop({
                kind: "failed",
                eligible: !INELIGIBLE_CODES.has(diagnostic.code),
                diagnostic,
              });
              return;
            }
            forwarded = true;
            return;
          }
          try {
            const table = state.evidence?.flush();
            if (table === undefined) request.sink.chunk(payload);
            else request.sink.chunk(payload, table);
          } catch (error) {
            stop({ kind: "incomplete", diagnostic: uiRenderDiagnosticOfV1(error, "sink") });
          }
        },
        end(): void {
          if (stopped) return;
          stopped = true;
          detach();
          const classified = classify();
          if (classified.kind !== "complete") {
            settle(forwarded ? afterShell(classified) : classified);
          } else if (!forwarded) {
            // `end()` without a shell write: the shell itself failed.
            settle(shellFailure());
          } else {
            settle({
              kind: "complete",
              failedFragments: classified.failedFragments,
              handledErrors: classified.handledErrors,
            });
          }
          // Solid disposes the render right after this write.
          queueMicrotask(() => releaseRenderScope(scope));
        },
      };
      // Start the render under its request event; its tree binds its own context scope (RenderScope).
      try {
        solid.provideRequestEvent(event, () =>
          solid
            .renderToStream(
              () =>
                observation.root(state.evidence, () => {
                  enterRenderScope(solid, scope, event, false);
                  if (levelledRouter !== undefined)
                    return solid.createComponent(levelledRouter, {});
                  if (state.frameClientProps === undefined)
                    return solid.createComponent(ref(entrySlot), {});
                  const frame = solid.frameTransformDirectResult(
                    (slots: Record<string, unknown>) => {
                      state.frameSlots = slots as RenderState["frameSlots"];
                      return observation.root(state.evidence, () =>
                        solid.createComponent(ref(entrySlot), {}),
                      );
                    },
                    { id: UI_NATIVE_FRAME_ROOT_ID_V1, args: [] },
                  );
                  return solid.createComponent(frame, state.frameClientProps);
                }),
              {
                renderId: hydration.renderId,
                manifest,
                onHead: (html) => {
                  headHtml += html;
                },
                onError: (error, context) => {
                  if (error === RENDER_STOP) return;
                  // Solid's report of a failed direct server-function call is not an outcome: the error
                  // is rethrown to its caller, and Solid does not report it again at the boundary it
                  // reaches. `classify` places it by where it landed.
                  if (context.kind === "server-function" && context.handling === "thrown") {
                    state.noteThrown(error, null);
                    return;
                  }
                  events.push({
                    error,
                    handling: context.handling ?? "failed",
                    boundary: context.boundary ?? null,
                  });
                  if (!stopped) stopOn(classify());
                },
              },
            )
            .pipe(writable),
        );
      } catch (error) {
        events.push({ error, handling: "failed", boundary: null });
        stopOn(classify());
      }
      if (request.signal?.aborted === true) onAbort();
      else if (request.deadline?.aborted === true) onDeadline();
      return settled;
    },
    async refreshFrame(request: UiFrameRenderRequestV1): Promise<UiFrameRenderOutcomeV1> {
      const refuse = (
        reason: Extract<UiFrameRenderOutcomeV1, { kind: "refused" }>["reason"],
      ): UiFrameRenderOutcomeV1 => Object.freeze({ kind: "refused", reason });
      const target = request.target;
      if (plan.entry.client !== null || target.kind === "region") return refuse("invalid-target");
      if (!Number.isSafeInteger(request.version) || request.version < 0)
        return refuse("invalid-frame");
      if (target.kind === "entry") {
        if (request.frameId !== UI_NATIVE_FRAME_ROOT_ID_V1) return refuse("invalid-frame");
      } else {
        const selected = routeLevelOf(target);
        if (selected === undefined) return refuse("invalid-target");
        if (request.frameId !== selected.address) return refuse("invalid-frame");
      }
      if (request.signal.aborted) return Object.freeze({ kind: "cancelled" });
      if (request.deadline.aborted) return Object.freeze({ kind: "deadline" });
      let url: URL;
      try {
        url = new URL(request.url);
      } catch {
        return refuse("invalid-target");
      }
      const entry = definitions.get(routedSlot) as { match?: unknown } | undefined;
      if (typeof entry?.match === "function") {
        let matches: unknown;
        try {
          matches = (entry.match as (path: string) => unknown)(url.pathname);
        } catch {
          return refuse("worker-failed");
        }
        if (!Array.isArray(matches)) return refuse("invalid-target");
        // An unmatched path's root Frame renders the entry under no route, as `render` does (the
        // entry is server-owned here); a route level needs its match.
        if (matches.length === 0) {
          if (target.kind !== "entry") return refuse("invalid-target");
        } else {
          const leaf = matches[matches.length - 1] as {
            readonly info?: { readonly _$karstRouteId?: unknown };
          };
          if (
            typeof leaf.info?._$karstRouteId !== "string" ||
            !plan.routeIds.includes(leaf.info._$karstRouteId)
          )
            return refuse("invalid-target");
        }
        if (target.kind === "route-level") {
          // The host derived the level args with the same Router matcher; recheck them against this
          // image's own Router so a level never renders under another URL's args.
          const level = (
            matches as readonly {
              readonly info?: { readonly _$karstRouteId?: unknown };
              readonly params?: Readonly<Record<string, unknown>>;
            }[]
          ).find((match) => match.info?._$karstRouteId === target.routeId);
          if (level === undefined || !sameLevelParams(level.params, target.params))
            return refuse("invalid-target");
        }
      } else if (target.kind === "route-level") return refuse("invalid-target");
      let levelRouter: unknown;
      if (target.kind === "route-level") {
        // A declared search is the host's validated output; the image's own schema rechecks it.
        if (Object.hasOwn(target, "search")) {
          const routes = (entry as { readonly routes?: unknown } | undefined)?.routes;
          const search = routeSearchOf(routes, target.routeId, url);
          if (
            search === undefined ||
            JSON.stringify(search.value) !== JSON.stringify(canonicalJsonOf(target.search))
          ) {
            return refuse("invalid-target");
          }
        }
        levelRouter = levelRouterOf(target.routeId, () => state.frameSlots?.children);
        if (levelRouter === undefined) return refuse("invalid-target");
      }

      const scope: RenderScope = { context: undefined };
      const state: RenderState = {
        scope,
        read: request.read,
        refusals: [],
        fault: () => undefined,
        regionOwners: new Map(),
        frameEntityKeys: new Map(),
        pairedReads: new Map(),
        optimisticViews: new Map(),
        optimism: optimistic ? renderOptimism : undefined,
        thrown: new Map(),
        noteThrown: () => undefined,
        rootFault: () => undefined,
        erroredFallbacks: new Set(),
        recordRoutes,
      };
      scope.state = state;
      const event = solid.createRequestEvent(new Request(url), {
        locals: {
          [UI_RENDER_STATE]: state,
          [UI_RENDER_REFUSAL_SINK]: (error: unknown) => {
            const diagnostic = uiRenderDiagnosticOfV1(error);
            if (READ_FAULT_CODES.has(diagnostic.code))
              state.fault({ diagnostic, ownerId: solid.getOwner()?.id ?? null });
          },
        },
      });
      let stopped = false;
      let finish!: (result: UiFrameRenderOutcomeV1) => void;
      const finished = new Promise<UiFrameRenderOutcomeV1>((resolve) => {
        finish = resolve;
      });
      // A level below the chain's first is placed by the Router under its layout: its root
      // instances' parent is not known, exactly as in the document render of the same level.
      const levelId = target.kind === "route-level" ? target.routeId : null;
      const levelChain =
        levelId === null || input.nativeRouter === undefined
          ? null
          : uiLevelledRouteChainV1(plan, input.nativeRouter, levelId);
      const placed =
        levelChain !== null && levelChain.length > 0 && levelChain[0]!.routeId !== levelId;
      void finished.then(recordEvidence(state, request.observation, placed ? "unavailable" : null));
      // Native teardown (rc.10+): aborting this signal abandons the render and disposes its root, so
      // authored cleanups run and pending sections stop. Every non-complete stop uses it; an
      // obsolete producer cannot keep authored work running after the host revoked it.
      const teardown = new AbortController();
      const abandon = (): void => {
        try {
          teardown.abort();
        } catch {
          /* an authored cleanup threw while its owner was disposed */
        }
        releaseRenderScope(scope);
      };
      /**
       * `external`: the host cancelled or the deadline passed. The render is abandoned at once,
       * before the Worker rejects its reads, so a cancelled render runs no authored error handling.
       * Inside a native callback the teardown waits one microtask instead.
       */
      const stop = (result: UiFrameRenderOutcomeV1, external = false): void => {
        if (stopped) return;
        stopped = true;
        finish(result);
        if (result.kind === "complete") {
          // Solid ended the stream; an authored error's close already queued its teardown.
          queueMicrotask(() => releaseRenderScope(scope));
          return;
        }
        if (external) abandon();
        else queueMicrotask(abandon);
      };
      /**
       * An authored render error that escaped a route level closes this delivery. The
       * level's own error record (no key: the whole Frame) and the native `complete` follow the
       * records already forwarded, and the delivery completes with its terminal witness: the
       * browser routes the error to the nearest authored `<Errored>` (in its Router, ancestors are
       * real components; here they are pass-throughs). The render is abandoned; nothing it writes
       * afterwards is forwarded, and its teardown faults are not this delivery's outcome.
       */
      let closing = false;
      /**
       * The original of the error in hand (the one Solid hands on is sanitized), from Solid's
       * boundary reports. Solid reports an error object once (its `verdicts` map suppresses a
       * re-report), and a hole sweep's `error` record has no report of its own, so each decision
       * takes only a report that can belong to it, and consumes it:
       * - the root containment's fallback: the `fallback` report Solid made synchronously before
       *   calling it, unless an authored `Errored`'s fallback or a forwarded record took it since;
       * - a keyed `error` record: the `client` report whose boundary is its key (rc.11 reports a
       *   late section failure, then `done(undefined, err)` writes the section's fragment and
       *   this record), else a `client` report made since the last forwarded record (a section
       *   that failed before the first flush surfaces as a hole sweep's record).
       * With no such report the error is a fault of this delivery (`worker-failed`).
       */
      type Report = {
        readonly error: unknown;
        readonly handling: "fallback" | "client";
        readonly boundary?: string;
      };
      let recent: Report | undefined;
      const sectionReports = new Map<string, Report>();
      const take = (report: Report | undefined): Report | undefined => {
        if (report === undefined) return undefined;
        if (recent === report) recent = undefined;
        if (report.boundary !== undefined && sectionReports.get(report.boundary) === report)
          sectionReports.delete(report.boundary);
        return report;
      };
      // An authored `Errored` that renders its fallback took the report Solid made for it.
      state.erroredFallback = () => {
        if (recent?.handling === "fallback") recent = undefined;
      };
      const closeWithAuthoredError = (error: unknown, report: Report | undefined): boolean => {
        // A read fault or refusal already stopped the render (`state.fault`, `noteThrown`); a
        // coded or unreported error is never authored error UI.
        if (
          stopped ||
          closing ||
          target.kind !== "route-level" ||
          report === undefined ||
          uiRenderDiagnosticOfV1(report.error).code !== UI_RENDER_FAILED_CODE
        )
          return false;
        closing = true;
        queueMicrotask(abandon);
        const message = error instanceof Error ? error.message : String(error);
        const frame = { id: request.frameId, version: request.version };
        tail = tail
          .then(async () => {
            if (stopped) return;
            await request.emit.record({ ...frame, r: { ":error": { message } } });
            if (stopped) return;
            await request.emit.record({ ...frame, r: { ":complete": true } });
            stop(Object.freeze({ kind: "complete" }));
          })
          .catch(() => stop(refuse("sink-failed")));
        return true;
      };
      state.fault = () => {
        if (!closing) stop(refuse("worker-failed"));
      };
      state.noteThrown = (error) => {
        if (!closing && uiRenderDiagnosticOfV1(error).code !== UI_RENDER_FAILED_CODE)
          stop(refuse("worker-failed"));
      };
      // The generated Helm root's boundary caught an error before this delivery's own root
      // containment (below) could: decide it exactly as that containment would.
      state.rootFault = (error) => {
        const report = take(recent?.handling === "fallback" ? recent : undefined);
        if (!closing && !closeWithAuthoredError(error, report)) stop(refuse("worker-failed"));
      };
      const onAbort = (): void => stop(Object.freeze({ kind: "cancelled" }), true);
      const onDeadline = (): void => stop(Object.freeze({ kind: "deadline" }), true);
      request.signal.addEventListener("abort", onAbort, { once: true });
      request.deadline.addEventListener("abort", onDeadline, { once: true });
      let tail = Promise.resolve();
      // The frame's owner chain tops out at the root Solid creates for it (enterRenderScope).
      if (solid.getOwner() !== null) throw planFault("solid-runtime:render-owner");
      try {
        solid.provideRequestEvent(event, () => {
          const stream = solid.renderServerComponent(
            (slots) =>
              observation.root(state.evidence, () => {
                enterRenderScope(solid, scope, event, true);
                state.frameSlots = slots as RenderState["frameSlots"];
                // Containment of the rc.11 defect: a synchronous throw that escapes every authored
                // boundary while another section is loading used to leave the native render root
                // uninitialized, and a later callback then threw uncaught (`Cannot access 'html'
                // before initialization`), crashing the Worker. Caught inside the root, it never
                // crashes the Worker. A route level's authored error closes the delivery with its
                // error record; anything else caught here is a fault of this delivery.
                return solid.createComponent(solid.Errored, {
                  fallback: (error: unknown) => {
                    // Solid may render the fallback more than once; the first decision stands.
                    const report = take(recent?.handling === "fallback" ? recent : undefined);
                    if (
                      !closing &&
                      !closeWithAuthoredError(
                        typeof error === "function" ? (error as () => unknown)() : error,
                        report,
                      )
                    ) {
                      stop(refuse("worker-failed"));
                    }
                    return null;
                  },
                  get children() {
                    return levelRouter === undefined
                      ? solid.createComponent(ref(entrySlot), {})
                      : solid.createComponent(levelRouter, { url: request.url });
                  },
                });
              }),
            {
              frame: { id: request.frameId, version: request.version },
              signal: teardown.signal,
              manifest,
              // The delivery's own bounds (deadline, record count) end a refresh with a coded outcome;
              // Solid's own bounds would end it as an ordinary `complete` instead.
              maxYields: 0,
              maxDurationMs: 0,
              onError: (error, context) => {
                if (context.handling === "fallback") recent = { error, handling: "fallback" };
                else if (context.handling === "client") {
                  recent =
                    typeof context.boundary === "string"
                      ? { error, handling: "client", boundary: context.boundary }
                      : { error, handling: "client" };
                  if (recent.boundary !== undefined) sectionReports.set(recent.boundary, recent);
                } else if (context.handling === "failed") {
                  // Solid logs a failed render only when no `onError` is given; keep its line.
                  console.error(error);
                }
              },
            },
          );
          stream.pipe({
            write(record) {
              if (stopped || closing) return;
              // A native error record ends this delivery, never as native completion (the
              // native `:complete` after it, and any late throw, is ignored). A route level's
              // authored section error closes it with the level's error record; any other
              // is a fault.
              const failure = nativeErrorRecord(record);
              if (failure !== undefined) {
                // A section's record carries `{ message }`; a hole sweep's carries the message itself.
                const raw = failure.error;
                const error =
                  typeof raw === "string"
                    ? raw
                    : (raw as { readonly message?: unknown } | undefined)?.message;
                const report =
                  failure.key === undefined
                    ? undefined
                    : take(
                        sectionReports.get(failure.key) ??
                          (recent?.handling === "client" ? recent : undefined),
                      );
                if (
                  !closeWithAuthoredError(
                    new Error(typeof error === "string" ? error : "UI route level render failed"),
                    report,
                  )
                ) {
                  stop(refuse("worker-failed"));
                }
                return;
              }
              // A report not decided before this record was handled in this output; it can never
              // explain a later unrelated error (a section's own report stays keyed by its boundary).
              recent = undefined;
              // The evidence this record's HTML names was minted before Solid wrote it.
              const table = state.evidence?.flush();
              tail = tail
                .then(async () => {
                  if (stopped) return;
                  if (table === undefined) await request.emit.record(record);
                  else await request.emit.record(record, table);
                })
                .catch(() => stop(refuse("sink-failed")));
            },
            end() {
              void tail.then(() => {
                if (!stopped && !closing) stop(Object.freeze({ kind: "complete" }));
              });
            },
          });
        });
      } catch {
        stop(refuse("worker-failed"));
      }
      if (request.signal.aborted) onAbort();
      else if (request.deadline.aborted) onDeadline();
      try {
        return await finished;
      } finally {
        request.signal.removeEventListener("abort", onAbort);
        request.deadline.removeEventListener("abort", onDeadline);
      }
    },
  });
}

type RouteNodeV1 = Readonly<Record<string, unknown>> & {
  readonly info?: { readonly _$karstRouteId?: unknown };
};

/**
 * A copy of an admitted, fully declared (non-lazy) route tree whose route objects keep their
 * paths, filters, search schemas and info. `visit` returns each copied route's replacement fields
 * given whether its subtree contains a route `selected` names; undefined when a route is not a
 * plain object, a subtree is lazy, or `visit` refuses.
 */
function mapRouteTree(
  routes: unknown,
  selected: (routeId: unknown) => boolean,
  visit: (source: RouteNodeV1, copy: Record<string, unknown>, contains: boolean) => boolean,
): unknown {
  const walk = (
    node: unknown,
  ): { readonly value: unknown; readonly contains: boolean } | undefined => {
    if (node === null || typeof node !== "object" || Array.isArray(node)) return undefined;
    const source = node as RouteNodeV1;
    const copy: Record<string, unknown> = { ...source };
    let contains = selected(source.info?._$karstRouteId);
    if (source.children !== undefined) {
      const children = list(source.children);
      if (children === undefined) return undefined;
      copy.children = children.value;
      contains ||= children.contains;
    }
    return visit(source, copy, contains) ? { value: copy, contains } : undefined;
  };
  const list = (
    value: unknown,
  ): { readonly value: unknown; readonly contains: boolean } | undefined => {
    if (!Array.isArray(value)) return walk(value);
    const mapped = value.map(walk);
    if (mapped.some((item) => item === undefined)) return undefined;
    return {
      value: mapped.map((item) => item!.value),
      contains: mapped.some((item) => item!.contains),
    };
  };
  return list(routes)?.value;
}

/**
 * The route tree of one level render: the target's component wrapped by `level`, every ancestor a
 * pass-through outlet and every other route empty; `preload` survives only on the target.
 * Undefined unless the target is exactly one route with a component.
 */
function routeLevelTree(
  routes: unknown,
  routeId: string,
  level: (native: unknown) => unknown,
): unknown {
  let found = 0;
  const passThrough = (props: { readonly children?: unknown }): unknown => props.children;
  const nothing = (): null => null;
  const tree = mapRouteTree(
    routes,
    (id) => id === routeId,
    (source, copy, contains) => {
      if (source.info?._$karstRouteId === routeId) {
        if (typeof source.component !== "function") return false;
        found += 1;
        copy.component = level(source.component);
        return true;
      }
      delete copy.preload;
      copy.component = contains ? passThrough : nothing;
      return true;
    },
  );
  return found === 1 ? tree : undefined;
}

/**
 * The route tree of a levelled document: each server level of the bootstrap chain wrapped by
 * `level`, without its `preload`: the level's own Router (`routeLevelTree`) keeps it on the target
 * and runs it there, so the outer route running it too would preload twice. Every other route, its
 * component and its `preload` exactly as authored.
 */
function levelledDocumentTree(
  routes: unknown,
  serverRouteIds: ReadonlySet<string>,
  level: (native: unknown, routeId: string) => unknown,
): unknown {
  let found = 0;
  const tree = mapRouteTree(
    routes,
    () => false,
    (source, copy) => {
      const id = source.info?._$karstRouteId;
      if (typeof id !== "string" || !serverRouteIds.has(id)) return true;
      if (typeof source.component !== "function") return false;
      found += 1;
      copy.component = level(source.component, id);
      delete copy.preload;
      return true;
    },
  );
  return found === serverRouteIds.size ? tree : undefined;
}

/** Router's `extractSearchParams`: each query key, a repeated key as an array of its values. */
function rawSearchOf(url: URL): Record<string, string | string[]> {
  const params: Record<string, string | string[]> = {};
  url.searchParams.forEach((value, key) => {
    const prior = params[key];
    params[key] =
      prior === undefined ? value : Array.isArray(prior) ? [...prior, value] : [prior, value];
  });
  return params;
}

/** Canonical JSON data (sorted keys) or undefined for anything else. */
function canonicalJsonOf(value: unknown, depth = 0): unknown {
  if (depth > 32) return undefined;
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value)) {
    const items = value.map((item) => canonicalJsonOf(item, depth + 1));
    return items.some((item) => item === undefined) ? undefined : items;
  }
  if (
    typeof value !== "object" ||
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
  ) {
    return undefined;
  }
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) {
    const item = canonicalJsonOf((value as Record<string, unknown>)[key], depth + 1);
    if (item === undefined) return undefined;
    out[key] = item;
  }
  return out;
}

/** Router's search output for one route: its schema's value, or the raw query when it reports issues. */
function routeSearchOf(
  routes: unknown,
  routeId: string,
  url: URL,
): { readonly value: unknown } | undefined {
  let schema: unknown;
  let found = 0;
  mapRouteTree(
    routes,
    () => false,
    (source) => {
      if (source.info?._$karstRouteId === routeId) {
        found += 1;
        schema = source.search;
      }
      return true;
    },
  );
  const validate = (
    schema as { readonly "~standard"?: { readonly validate?: unknown } } | undefined
  )?.["~standard"]?.validate;
  if (found !== 1 || typeof validate !== "function") return undefined;
  const raw = rawSearchOf(url);
  let outcome: unknown;
  try {
    outcome = (validate as (value: unknown) => unknown).call(
      (schema as Record<string, unknown>)["~standard"],
      raw,
    );
  } catch {
    return undefined;
  }
  if (
    outcome === null ||
    typeof outcome !== "object" ||
    typeof (outcome as { then?: unknown }).then === "function"
  )
    return undefined;
  const result = outcome as { readonly issues?: unknown; readonly value?: unknown };
  const value = canonicalJsonOf(result.issues ? raw : result.value);
  return value === undefined ? undefined : { value };
}

/** Router's matched params of one level (defined strings only) equal the host-derived level params. */
function sameLevelParams(
  matched: Readonly<Record<string, unknown>> | undefined,
  params: Readonly<Record<string, string>>,
): boolean {
  const own = Object.entries(matched ?? {}).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string",
  );
  return (
    own.length === Object.keys(params).length &&
    own.every(([name, value]) => params[name] === value)
  );
}

const RECOVERABLE: ReadonlySet<string> = new Set(["derived", "Loading"]);
const ERROR_OWNERS: ReadonlySet<string> = new Set(["Errored"]);

type PublicQuery = ((...args: readonly unknown[]) => Promise<unknown>) & {
  readonly key: string;
  readonly keyFor: (...args: readonly unknown[]) => string;
};

interface NativeQueryPlan {
  readonly queryId: string;
  /** The query's source reference in this install's release. */
  readonly sourceServerReferenceId: string;
  readonly routerKey: string;
}

/**
 * A compiled query stub's bind plan names the query by `queryId` and its source by callable key;
 * the install's identity table supplies the source reference. A query or source the table does not
 * hold, or holds with another Router key or source, cannot be correlated in this release.
 */
function nativeQueryPlan(
  value: unknown,
  callableReferences: ReadonlyMap<string, string>,
  queryIdentities: ReadonlyMap<string, NativeServerIdentityQueryV1>,
): NativeQueryPlan {
  const record =
    value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
  if (
    typeof record.queryId !== "string" ||
    typeof record.sourceCallableKey !== "string" ||
    typeof record.routerKey !== "string" ||
    record.routerKey.length === 0
  ) {
    throw managedQueryFault("malformed-native-query");
  }
  const identity = queryIdentities.get(record.queryId);
  if (
    identity === undefined ||
    identity.routerKey !== record.routerKey ||
    callableReferences.get(record.sourceCallableKey) !== identity.sourceServerReferenceId
  ) {
    throw managedQueryFault("native-query-correlation-mismatch");
  }
  return Object.freeze({
    queryId: record.queryId,
    sourceServerReferenceId: identity.sourceServerReferenceId,
    routerKey: record.routerKey,
  });
}
