import {
  createMemo,
  createRoot,
  getOwner,
  onCleanup,
  runWithOwner,
  setCaughtErrorHook,
  setDetachedRootsHook,
} from "solid-js";
import type { ClientStore } from "../application-client";
import { containedFaultCause } from "../execution-error";
import {
  documentPageObservation,
  documentPageObservationOff,
  recordCaughtError,
} from "../page-observation";
import type { KernelBoundary } from "../claimant-boundary";
import {
  isAppErrorBoundary,
  kernelBoundaryOf,
  reportAppCaughtError,
} from "../component-error-handoff";
import { imageBoundaryKey } from "./solid-boundary";
import {
  componentRenderDiagnostic,
  retainedLibraryRoots,
  type ClientInterpreterStopCauseDiagnostic,
} from "../shared-client-adapter";
import { retiredLifetimeOf } from "@karst/nf-interpreter/evaluator";
import type {
  ClientDiagnosticParams,
  ObservationReleaseV1,
  SiteRecord,
  SiteTable,
  SlotId,
} from "@karst/atlas";

import {
  ADMITTED_SERVER_OPERATION_BINDER,
  GENERATED_ROOT_CLIENT_ONLY,
  GENERATED_ROOT_FAULT_PORT,
  MANAGED_ROUTER_ACTION_BINDER,
  MANAGED_QUERY_READ_BINDER,
  NATIVE_ROUTER_QUERY_BINDER,
  type AdmittedServerOperationBinder,
  type GeneratedRootFaultPort,
  type ManagedRouterActionBinder,
  type ManagedQueryReadBinder,
  type NativeRouterQueryBinder,
} from "../image-shared/module-execution";
import type { ClientOnlyAfterHydration } from "./client-only";
import type { ForRetentionDescriptor } from "../image-shared/for-retention";
import { nativeRouterNotFoundV1 } from "../image-shared/native-router-not-found";
import { attachNativeLists, nativeListRoots, releaseNativeLists } from "./native-list";
import { attachCompiledObservation, type CompiledObservation } from "./compiled-observation";
import {
  clearAttachmentInstances,
  createAttachmentPort,
  type AttachmentPort,
} from "./attachment-port";
import { mountRouteLevel, wrapAt } from "./chain";
import {
  attachChildOwners,
  hoistedChildRoots,
  holdUntilSweep,
  releaseChildOwners,
  retireChildOwners,
} from "./child-owner";
import {
  clearFaults,
  clearSlotFailing,
  ClientExecutionError,
  publishClientDiagnostic,
  publishClientStop,
  publishContainedComponentError,
  publishManagedReadHostFault,
  serverCodeFaultRepeats,
} from "./faults";
import { clientHostDiagnostic } from "./program-client-image";
import { componentErrorBoundaryOf, createRegistry, currentSlotPlacement } from "./registry";
import { definePreviewSlots } from "./patch-transaction";
import { clearSignalOrigins, createSignalOriginPort, type SignalOriginPort } from "./signal-origin";
import { createSiteBook } from "./sites";
import { attachStableHosts, releaseStableHosts } from "./stable-host";
import {
  attachManagedQueryCapability,
  beginManagedQuerySubscriberReplacement,
  detachManagedQueryCapability,
  managedPublicQueryIdOf,
  managedQueryReadBinderFor,
  registerUnclassifiedManagedQueryRead,
  type ManagedQueryCapabilityOptions,
} from "./managed-query-read";

export interface ClientExecutionContext {
  readonly _$clientStore?: ClientStore;
  readonly _$define: (id: SlotId, body: unknown) => void;
  /**
   * A slot's component handle; with `"call"`, the plain function a direct call runs; with `"use"`,
   * a module-scope unit's JSX-head handle; with `"load"`, a module scope's reference (`Registry.ref`).
   */
  readonly _$ref: (id: SlotId, mode?: "call" | "load" | "use") => (props: unknown) => unknown;
  /** Compiler-owned exact native Router occurrence mount; the server render context has its own. */
  readonly _$route?: typeof mountRouteLevel;
  /** Every Router the compiler emits passes through it: the default "page not found". */
  readonly _$notFound: typeof nativeRouterNotFoundV1;
  readonly _$sites: (id: SlotId, table: SiteTable) => void;
  readonly _$at: <P>(
    component: (props: P) => unknown,
    site: SiteRecord,
    kind: "site" | "show" | "for" | "index",
    /** false: compiler found no single invocation identity; use stock child/host lifetime. */
    retention?: ForRetentionDescriptor | false,
  ) => (props: P) => unknown;
  /**
   * Registration around a native `createSignal` pair. Solid
   * creates the pair; this records it in the store's live-origin index and
   * returns the same object, never another one. The kernel seed belongs to
   * the signal plan, not to this supplier.
   */
  readonly _$origin: SignalOriginPort;
  /**
   * Dormant attachment registration (`attachment-port.ts`). Emitted
   * only by projects with `execution.attachmentHooks` on; `getOwner` + `onCleanup` only.
   */
  readonly _$attach: AttachmentPort;
  /**
   * Runtime tracking table of one compiled declaration (`compiled-observation.ts`). Emitted only
   * with `execution.runtimeTracking` on, so present only on a store whose image tracks.
   */
  readonly _$track?: CompiledObservation["table"];
  readonly _$import: (
    request: Readonly<{
      tableId: string;
      authoredSpecifier: string;
    }>,
  ) => Promise<unknown>;
  readonly _$namespace: (id: string, thunk: () => unknown) => void;
  readonly projectNamespace: (id: string) => (() => unknown) | undefined;
  readonly dispose: () => void;
}

/**
 * Cold/delta default initializers receive the invoker. The store object
 * `currentClient()` returns never carries it.
 */
export type ClientModuleExecutionContext = ClientExecutionContext & {
  readonly [ADMITTED_SERVER_OPERATION_BINDER]: AdmittedServerOperationBinder;
  readonly [MANAGED_ROUTER_ACTION_BINDER]: ManagedRouterActionBinder;
  readonly [MANAGED_QUERY_READ_BINDER]: ManagedQueryReadBinder;
  readonly [NATIVE_ROUTER_QUERY_BINDER]: NativeRouterQueryBinder;
  readonly [GENERATED_ROOT_FAULT_PORT]: GeneratedRootFaultPort;
  readonly [GENERATED_ROOT_CLIENT_ONLY]: typeof ClientOnlyAfterHydration;
};

/** Public initializer shape; authored/runtime consumers see only the base store. */
export type ClientModuleInitializer = (client: ClientExecutionContext) => void;

/** Internal generated-module shape carrying the non-public binder context. */
export type GeneratedClientModuleInitializer = (client: ClientModuleExecutionContext) => void;

let current: ClientExecutionContext | undefined;
let currentHasSlot: ((id: SlotId) => boolean) | undefined;
const storeHasSlot = new WeakMap<ClientExecutionContext, (id: SlotId) => boolean>();
let installing = false;

/** Live `runOwned` roots: detached, with the creator's context. */
const ownedRoots = new Set<object>();

/** The nearest boundary of `node`; a slot node is in its own component boundary. */
const boundaryAt = (node: object): KernelBoundary | null =>
  componentErrorBoundaryOf(node) ?? kernelBoundaryOf(imageBoundaryKey(), node) ?? null;

/**
 * The app's own error boundary collected `error`, thrown by `thrower` and read by `reader`: the
 * component's fault is still reported. A `held` error is a hydrated boundary keeping the server's
 * fallback up; the client threw nothing, so nothing is reported.
 */
function appCaughtError(
  boundary: object,
  error: unknown,
  thrower: object,
  held: boolean,
  reader: object,
): boolean {
  if (!isAppErrorBoundary(boundary as KernelBoundary)) return false;
  if (!held) reportAppCaughtError(thrower, boundaryAt(thrower), boundaryAt(reader), error);
  return true;
}

/** {@link appCaughtError}, and the page observation records what the boundary caught. */
function observedAppCaughtError(
  boundary: object,
  error: unknown,
  thrower: object,
  held: boolean,
  reader: object,
): void {
  if (appCaughtError(boundary, error, thrower, held, reader))
    recordCaughtError(boundary, error, thrower);
}

function* detachedRoots(): Generator<object> {
  yield* hoistedChildRoots();
  yield* nativeListRoots();
  yield* retainedLibraryRoots();
  yield* ownedRoots;
}

export function installClientExecution(
  importAuthored: ClientExecutionContext["_$import"] = () =>
    Promise.reject(new Error("authored dynamic-import broker is not installed")),
  managedQuery?: ManagedQueryCapabilityOptions,
  /** `execution.runtimeTracking` of the image this store runs. */
  runtimeTracking = true,
  /** The project release the store installs: its observation basis. */
  release?: ObservationReleaseV1,
): ClientExecutionContext {
  installing = true;
  try {
    clearFaults();
    // An error fallback's effect withdraw also walks the roots hoisted children and rows detach.
    setDetachedRootsHook(detachedRoots);
    // The app's own error boundaries report the component fault they caught, as the component's
    // boundary would have, and tell the page what they caught (off without tracking: nothing is
    // observed). Karst's component boundary reports what it contains itself.
    setCaughtErrorHook(runtimeTracking ? observedAppCaughtError : appCaughtError);
    let store!: ClientExecutionContext;
    let registry!: ReturnType<typeof createRegistry>;
    const siteBook = createSiteBook();
    const projectNamespaces = new Map<string, () => unknown>();
    const disposers = new Set<() => void>();
    /** Retired runs whose refused callback this page reported. */
    const refusedRuns = new WeakSet<object>();
    registry = createRegistry(
      siteBook,
      (id) => {
        retireChildOwners(id, store);
      },
      () => store,
    );
    const origin = createSignalOriginPort();
    const attach = createAttachmentPort();
    const lists = attachNativeLists(origin);
    // Off: nothing is observed, and Send-time capture reads the page as page-context-free.
    if (!runtimeTracking) documentPageObservationOff();
    // Bound to `store` once it exists; compiled code reaches it only after this function returns.
    let observation: ReturnType<typeof attachCompiledObservation> | undefined;
    store = {
      _$clientStore: Object.freeze({
        routerNotFound: nativeRouterNotFoundV1,
        fileRouteComponent: (
          slot: SlotId,
          identity: readonly string[],
          params: readonly string[] | undefined,
        ) => {
          const component = registry.ref(slot);
          return (props: unknown) => {
            const routeProps = props as { params: Record<string, unknown> };
            // The level's own match: Router's `params` also hold its children's.
            const key = createMemo(
              () =>
                JSON.stringify([
                  identity,
                  Object.fromEntries(
                    (params ?? Object.keys(routeProps.params).sort()).flatMap((name) =>
                      typeof routeProps.params[name] === "string"
                        ? [[name, routeProps.params[name]]]
                        : [],
                    ),
                  ),
                ]),
              { transparent: true },
            );
            return createMemo(() => mountRouteLevel(component, key(), () => component(props)), {
              transparent: true,
            });
          };
        },
        runtimeTracking,
        // The document's one observation; off, nothing is observed.
        ...(runtimeTracking ? { observation: documentPageObservation(true) } : {}),
        hostDiagnostic: clientHostDiagnostic,
        onComponentError: (slot: string, cause: unknown) => {
          if (cause instanceof ClientExecutionError && containedFaultCause(cause) === undefined) {
            publishContainedComponentError(slot, cause);
            return;
          }
          if (publishManagedReadHostFault(cause, slot) || serverCodeFaultRepeats(cause, slot))
            return;
          const diagnostic = componentRenderDiagnostic(slot, cause);
          publishContainedComponentError(
            slot,
            new ClientExecutionError(
              diagnostic.code,
              "component render failed",
              diagnostic.fault,
              diagnostic.params,
              diagnostic.repairId,
            ),
            cause,
          );
        },
        onComponentRun: clearSlotFailing,
        // Page code called a callback a retired run left in module state (a reverted preview's
        // component's listener): reported once per retired run; the page keeps running.
        onRetiredCall: (refusal: unknown, declaration: string) => {
          const run = retiredLifetimeOf(refusal);
          if (run === undefined || refusedRuns.has(run)) return;
          refusedRuns.add(run);
          publishClientDiagnostic(
            new ClientExecutionError(
              "KST_APP_RETIRED_CALLBACK",
              "page code called a callback of a retired component run; it did not run",
              "user",
              { declaration },
              "clean-up-module-callbacks",
            ),
          );
        },
        onStopped: (diagnostic: ClientInterpreterStopCauseDiagnostic) => {
          // The client channel admits strings, numbers, booleans and string lists; a null `causeCode` is omitted.
          const params = Object.fromEntries(
            Object.entries(diagnostic.repair.params).filter(
              ([, value]) =>
                typeof value === "string" ||
                typeof value === "number" ||
                typeof value === "boolean" ||
                (Array.isArray(value) && value.every((item) => typeof item === "string")),
            ),
          ) as ClientDiagnosticParams;
          publishClientDiagnostic(
            diagnostic.fault === "user"
              ? new ClientExecutionError(
                  diagnostic.code,
                  "interpreted client instance stopped",
                  "user",
                  params,
                  diagnostic.repair.id,
                )
              : new ClientExecutionError(
                  diagnostic.code,
                  "interpreted client instance stopped",
                  "system",
                  params,
                  diagnostic.repair.id,
                ),
          );
          // Its root unmounted, so the page shows nothing: the shell recovers a system stop's page.
          publishClientStop(diagnostic.fault);
        },
        identity: {},
        onDispose: (dispose: () => void) => {
          disposers.add(dispose);
        },
        currentPlacement: currentSlotPlacement,
        // Released interpreted views wait, as body-level children do, for the successor run.
        holdUntilSweep: (dispose: () => void, untilSettled: boolean) =>
          holdUntilSweep(store, dispose, untilSettled),
        // Interpreted component reads reach this client's managed query capability here; each
        // member refuses or does nothing while the capability is not attached.
        previewSlots: (bodies: ReadonlyMap<SlotId, unknown>) =>
          definePreviewSlots(registry, bodies),
        managedQueryReads: Object.freeze({
          bind: (plans: unknown) => managedQueryReadBinderFor(store)(plans),
          queryIdOf: (value: unknown) => managedPublicQueryIdOf(store, value),
          registerUnclassified: () => registerUnclassifiedManagedQueryRead(store),
          beginReplacement: (
            ownerSlots: readonly string[],
            options?: { readonly readAgain?: "unsettled" },
          ) => beginManagedQuerySubscriberReplacement(store, ownerSlots, options),
        }),
        // This is an actual installed Solid root, detached from a slot body run.
        // Provider values keep their exact native identities; its lifetime belongs to the store.
        runOwned: <T>(run: (dispose: () => void) => T): T => {
          const inheritedContext = getOwner()?._context;
          return runWithOwner(null, () =>
            createRoot((dispose) => {
              disposers.add(dispose);
              const owner = getOwner();
              if (owner !== null) ownedRoots.add(owner);
              // A root disposed before the store (a released view) leaves the store's list.
              onCleanup(() => {
                disposers.delete(dispose);
                if (owner !== null) ownedRoots.delete(owner);
              });
              if (owner !== null && inheritedContext !== undefined)
                owner._context = inheritedContext;
              return run(dispose);
            }),
          );
        },
      }),
      _$define: registry.define,
      _$ref: registry.ref,
      _$route: mountRouteLevel,
      _$notFound: nativeRouterNotFoundV1,
      _$sites: registry.sites,
      _$at: (component, site, kind, retention) =>
        wrapAt(component, site, kind, retention, lists, observation),
      _$origin: origin,
      _$attach: attach,
      ...(runtimeTracking
        ? {
            _$track: (...table: Parameters<CompiledObservation["table"]>) =>
              observation!.table(...table),
          }
        : {}),
      _$import: importAuthored,
      _$namespace: (id, thunk) => {
        if (projectNamespaces.has(id)) {
          throw new Error(`duplicate project namespace ${JSON.stringify(id)}`);
        }
        projectNamespaces.set(id, thunk);
      },
      projectNamespace: (id) => projectNamespaces.get(id),
      dispose: () => {
        let failure: unknown;
        for (const dispose of disposers) {
          try {
            dispose();
          } catch (error) {
            failure ??= error;
          }
        }
        disposers.clear();
        registry.clear();
        observation?.dispose();
        siteBook.dispose();
        clearSignalOrigins(store);
        clearAttachmentInstances(store);
        projectNamespaces.clear();
        // Hosts and children are store-scoped. Releasing only this store's tables is what
        // stops a second store in the same process from resurrecting this one's detached
        // node or child, and what stops disposing this store from wiping a neighbour's.
        releaseStableHosts(store);
        releaseChildOwners(store);
        releaseNativeLists(origin);
        if (current === store) {
          current = undefined;
          currentHasSlot = undefined;
        }
        detachManagedQueryCapability(store);
        if (failure !== undefined) throw failure;
      },
    };
    if (runtimeTracking)
      observation = attachCompiledObservation(store, registry.definition, release);
    // A release classifies a preview's own slot as an add (`RegistryEntry.previewOwned`).
    storeHasSlot.set(store, registry.released);
    attachStableHosts(store);
    attachChildOwners(store);
    if (managedQuery !== undefined) {
      attachManagedQueryCapability(store, managedQuery);
    }
    current = store;
    currentHasSlot = registry.released;
    return store;
  } finally {
    installing = false;
  }
}

/**
 * Select an already-created store without constructing or disposing either
 * side. Cold activation uses this to restore the retained predecessor after a
 * candidate reveal fails.
 */
export function selectClientExecution(store: ClientExecutionContext | undefined): void {
  if (installing) throw new Error("selectClientExecution: installClientExecution is in flight");
  current = store;
  currentHasSlot = store === undefined ? undefined : storeHasSlot.get(store);
}

export function currentClient(): ClientExecutionContext {
  if (installing) throw new Error("currentClient: installClientExecution is in flight");
  if (!current) throw new Error("currentClient: no client installed");
  return current;
}

export function entryIsDefined(id: SlotId): boolean {
  return currentHasSlot?.(id) ?? false;
}
