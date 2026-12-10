/**
 * Module-execution contract shared by the client compiler and (later) the
 * runtime installer. Not part of the public compile or runtime barrels.
 */

import type { SlotId } from "@karst/atlas";

/** Client-context property holding the runtime-owned admitted-operation binder. */
export const ADMITTED_SERVER_OPERATION_BINDER = "_$bindAdmittedServerOperation" as const;

/** Client-context property holding the private-lifecycle Router action binder. */
export const MANAGED_ROUTER_ACTION_BINDER = "_$bindManagedRouterAction" as const;

/** Private module-context property holding the exact-plan managed-query binder. */
export const MANAGED_QUERY_READ_BINDER = "_$bindManagedQueryReads" as const;

/** Private module-context binder for emitted native Router query references. */
export const NATIVE_ROUTER_QUERY_BINDER = "_$bindNativeRouterQuery" as const;

/**
 * Module-context port the generated Helm root's boundary calls with a project render error.
 * False: the revision root is still mounting, so the boundary rethrows
 * and the boot's rollback path runs. True: the runtime published a coded diagnostic and the
 * boundary shows its fallback.
 */
export const GENERATED_ROOT_FAULT_PORT = "_$containRootFault" as const;

export type GeneratedRootFaultPort = (error: unknown) => boolean;

/**
 * Module-context port carrying the served library's `ClientOnlyAfterHydration` to the generated
 * Helm root. The root lives in the ecosystem bundle and cannot import the
 * library: hydration state is library module state, and a second copy would never see it. The
 * SSR renderer supplies its own server equivalent, which renders only the fallback.
 */
export const GENERATED_ROOT_CLIENT_ONLY = "_$rootClientOnly" as const;

/**
 * An island document's projected module export carrying `karst/helm`'s
 * `mountEmbeddedHelmPanel` from the ecosystem module. The island runtime never
 * boots the generated root; it mounts the panel through this export after the island hydrated.
 */
export const ISLAND_HELM_PANEL_EXPORT = "_$karstHelmPanel" as const;

/** `karst/helm`'s browser-only panel mount, re-exported by an island projection. */
export const HELM_PANEL_MOUNT_EXPORT = "mountEmbeddedHelmPanel" as const;

/**
 * Mounts the application's panel into the document's `[data-helm]`; returns the
 * dispose. `object`, not `Document`: this module is also compiled without the DOM library.
 */
export type IslandHelmPanelMount = (document: object) => () => void;

/**
 * The generated Helm root's slot name (`<projectId>#host-helm-root`). A module that
 * registers it receives `GENERATED_ROOT_FAULT_PORT` and `GENERATED_ROOT_CLIENT_ONLY` as register
 * parameters.
 */
export const HELM_ROOT_SLOT_NAME = "host-helm-root" as const;

/**
 * The server `createHelmRoot`'s property holding the entry reference it wraps
 * (`helm/src/panel/helm-root.server.ts`, the same registered symbol). The SSR renderer
 * resolves it to the routed entry's slot.
 */
export const HELM_ROOT_ROUTED_ENTRY = Symbol.for("karst.helm-root.routed-entry");

/**
 * The binder validates one complete generated roster and returns positional,
 * zero-argument openers. Neither it nor the broad client context crosses into
 * authored registration scope.
 */
export type ManagedQueryReadBinder = (plans: unknown) => readonly (() => unknown)[];

/**
 * Module initialization stages the closed plan and receives a correlator.
 * A lazy authored scope later gives that correlator Router's actual public
 * query, even after the staging patch commits or an unchanged image retags it.
 */
export type NativeRouterQueryBinder = (
  plan: unknown,
) => (publicQuery: unknown) => (...args: readonly unknown[]) => Promise<unknown>;

/**
 * Source key closed by generated code. Application arguments are not this object. The release's
 * server identity table maps it to the reference id a call carries, read when the call is sent.
 */
export type AdmittedServerOperationClosedBinding = {
  readonly callableKey: string;
};

/**
 * Source keys closed over by one admitted native Router action projection: its
 * `callableKey` names the operation the action calls; the reference id is read from the release's
 * table at dispatch.
 */
export type ManagedRouterActionClosedBinding = {
  readonly actionProjectionId: string;
  readonly declarationSiteId: string;
  readonly callableKey: string;
};

/**
 * Runtime-owned binder. It accepts the closed identity once and returns a
 * closure that accepts only ordinary application arguments.
 */
export type AdmittedServerOperationBinder = (
  binding: unknown,
) => (...args: readonly unknown[]) => Promise<unknown>;

export type ManagedRouterActionBinder = (
  binding: unknown,
) => (...args: readonly unknown[]) => Promise<unknown>;

/**
 * Patch-local binding change. Generated successor modules receive only
 * `bind`; the loader owns commit/abort with the structural patch.
 */
export interface ManagedRouterActionBindingTransaction {
  readonly bind: ManagedRouterActionBinder;
  commit(): void;
  abort(): void;
}

export type BeginManagedRouterActionBindings = () => ManagedRouterActionBindingTransaction;

/**
 * Patch-wide native-query correlation change. Unlike action bindings, query
 * adapters share one ReleaseImage identity, so one transaction spans every
 * generated module in the successor.
 */
export interface NativeRouterQueryBindingTransaction {
  binderFor(slot: SlotId): NativeRouterQueryBinder;
  readonly touchedSlots: ReadonlySet<SlotId>;
  commit(): void;
  abort(): void;
}

export type BeginNativeRouterQueryBindings = (
  predecessorImageId: string,
  successorImageId: string,
  affectedSlots: ReadonlySet<SlotId>,
) => NativeRouterQueryBindingTransaction;

/**
 * Generated initializer shape for a missing/nonfunction binder. Matches the
 * registered KST_SERVER_TRANSPORT_UNAVAILABLE code, fault, and primary repair — not a bare TypeError.
 */
export const ADMITTED_SERVER_OPERATION_BINDER_REFUSAL = Object.freeze({
  code: "KST_SERVER_TRANSPORT_UNAVAILABLE" as const,
  fault: "system" as const,
  message: "pre-accept transport/session infrastructure refusal",
  params: Object.freeze({ phase: "pre-accept" as const }),
  repairId: "retry-after" as const,
});

export type AdmittedServerOperationBinderRefusal = typeof ADMITTED_SERVER_OPERATION_BINDER_REFUSAL;

export function isAdmittedServerOperationBinderRefusal(
  value: unknown,
): value is AdmittedServerOperationBinderRefusal {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as Partial<AdmittedServerOperationBinderRefusal>;
  return (
    candidate.code === ADMITTED_SERVER_OPERATION_BINDER_REFUSAL.code &&
    candidate.fault === ADMITTED_SERVER_OPERATION_BINDER_REFUSAL.fault &&
    candidate.message === ADMITTED_SERVER_OPERATION_BINDER_REFUSAL.message &&
    candidate.repairId === ADMITTED_SERVER_OPERATION_BINDER_REFUSAL.repairId &&
    candidate.params !== null &&
    typeof candidate.params === "object" &&
    candidate.params.phase === ADMITTED_SERVER_OPERATION_BINDER_REFUSAL.params.phase
  );
}
