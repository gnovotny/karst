import { createComponent, type Component } from "solid-js";
import { clientOnly, hydrate } from "@solidjs/web";
import {
  applyFrameResponse,
  createFrameHost,
  installServerComponents,
  setDeferredHydration,
} from "@solidjs/web/frames";
import type { InvocationTransportPort } from "../index";
import {
  UI_NATIVE_FRAME_ROOT_ID_V1,
  uiLevelledRouteChainV1,
  uiNativeSlotAddressV1,
  type ClientModuleBroker,
  type ClientRevisionBootDiagnostic,
  type ClientHydrationOutcomeV1,
  type ClientHydrationRootOutcomeV1,
  type ClientRevisionHydrationV1,
  type ReleaseImageId,
  type RuntimeSignalPlanV1,
  type NativeSolidDataOperations,
  nativeServerIdentitiesV1,
  type UiPlanV1,
  uiPlanSiteKeyV1,
  type ObservationReleaseV1,
} from "@karst/atlas";

import {
  ADMITTED_SERVER_OPERATION_BINDER,
  GENERATED_ROOT_CLIENT_ONLY,
  GENERATED_ROOT_FAULT_PORT,
  ISLAND_HELM_PANEL_EXPORT,
  MANAGED_QUERY_READ_BINDER,
  MANAGED_ROUTER_ACTION_BINDER,
  NATIVE_ROUTER_QUERY_BINDER,
  type IslandHelmPanelMount,
} from "../image-shared/module-execution";
import { createAdmittedServerOperationRuntime } from "./admitted-server-operation";
import {
  installGeneratedSingleFlight,
  installIslandClientImage,
  nativeRouteChainOf,
  sendableNativeRouteChain,
  singleFlightSuccessorRefusal,
  type InstalledGeneratedSingleFlight,
  type NativeRouteChain,
  type NativeRouterInstance,
} from "./boot";
import { openHydrationSession } from "./hydration";
import {
  installClientExecution,
  type ClientExecutionContext,
  type GeneratedClientModuleInitializer,
} from "./install";
import {
  assertRetainedNativeRouterQueryBindings,
  followManagedQueryServerSide,
  managedQueryReadBinderFor,
  nativeRouterQueryBinderFor,
  refreshRetainedNativeRouterQueries,
  revalidateChangedNativeQuerySources,
} from "./managed-query-read";
import { createPatchLoader, type ClientRevealSuccessor, type PatchLoader } from "./patch-loader";
import { registryForStore } from "./registry";
import { compiledObservationOf } from "./compiled-observation";
import { setSiteModuleUrl } from "./sites";
import { containGeneratedRootFault } from "./unhandled-error";
import { decideClientReactiveJournal } from "./reactive-journal";
import {
  publishRecordRoutesV1,
  retractRecordRouteMapV1,
  type PageRoutesV1,
} from "../image-shared/record-routes";
import { ClientOnlyAfterHydration } from "./client-only";
import { NATIVE_SINGLE_FLIGHT_PUBLICATION_EXPORT } from "../image-shared/native-single-flight-publication";
import {
  createUiRouteLevels,
  frameSlotValue,
  uiRouteNavigationApiV1,
  type UiRouteNavigationNativeV1,
  type UiRouteNavigationPortV1,
} from "./ui-route-navigation";

type FrameHost = ReturnType<typeof createFrameHost>;

type IslandRouterApi = Readonly<{
  _$karstCreateUiRouter: (
    config: unknown,
  ) => ((props: Record<string, unknown>) => unknown) & Partial<NativeRouterInstance>;
  _$karstDefineUiRoutes: (routes: readonly unknown[]) => unknown;
  _$karstUiBrowserHistory: unknown;
  _$karstUiCreateBeforeLeave: unknown;
}>;

/** Rebuild only Router ownership for the admitted route tree; every route body remains the Frame. */
function islandRouter(
  api: IslandRouterApi,
  nativeData: NativeSolidDataOperations,
  frame: () => unknown,
): ((props: Record<string, unknown>) => unknown) & Partial<NativeRouterInstance> {
  const rows = new Map(nativeData.router.routes.map((row) => [row.routeId, row]));
  const childIds = new Set(nativeData.router.routes.flatMap((row) => row.children));
  const route = (id: string): unknown => {
    const row = rows.get(id);
    if (row === undefined) throw new TypeError("UI island Router route is absent from native data");
    return {
      path: row.pathContract,
      info: { _$karstRouteId: row.routeId },
      component:
        row.children.length === 0
          ? () => frame()
          : (props: { readonly children?: unknown }) => props.children ?? frame(),
      ...(row.children.length === 0 ? {} : { children: row.children.map(route) }),
    };
  };
  const roots = nativeData.router.routes
    .filter((row) => !childIds.has(row.routeId))
    .map((row) => route(row.routeId));
  if (roots.length === 0) throw new TypeError("UI island Router has no root route");
  const config = { routes: api._$karstDefineUiRoutes(roots) };
  const hook = (globalThis as Record<symbol, unknown>)[
    Symbol.for("karst.router.document-navigation.v1")
  ];
  const admitted =
    typeof hook === "function"
      ? (hook as (config: unknown, history: unknown, beforeLeave: unknown) => unknown)(
          config,
          api._$karstUiBrowserHistory,
          api._$karstUiCreateBeforeLeave,
        )
      : config;
  return api._$karstCreateUiRouter(admitted);
}

/** Forward checked outer records through Solid's public Frame transport as they arrive. */
export async function applyGuardedUiFrameResponse(
  input: Readonly<{
    records: AsyncIterable<string>;
    frameHost: FrameHost;
  }>,
): Promise<void> {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const record of input.records) {
          const bytes = encoder.encode(record);
          if (bytes.length > 0xffffffff)
            throw new RangeError("native Frame record exceeds its bound");
          const prefix = encoder.encode(`;0x${bytes.length.toString(16).padStart(8, "0")};`);
          const framed = new Uint8Array(prefix.length + bytes.length);
          framed.set(prefix);
          framed.set(bytes, prefix.length);
          controller.enqueue(framed);
        }
        controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
  });
  await applyFrameResponse(
    new Response(stream, {
      headers: { "X-Frame-Stream": UI_NATIVE_FRAME_ROOT_ID_V1 },
    }),
    input.frameHost,
  );
}

/**
 * The live admitted native route of a levelled document: Router's own match of the current location.
 * Undefined before the level Router exists or when it matches nothing: the action then takes a
 * direct answer.
 */
function liveLevelRoute(
  navigation: UiRouteNavigationNativeV1 | undefined,
): NativeRouteChain | undefined {
  const matches = navigation?.match(globalThis.location.pathname);
  return matches === null || matches === undefined ? undefined : sendableNativeRouteChain(matches);
}

export interface UiIslandRevisionInputV1 {
  readonly plan: UiPlanV1;
  readonly releaseImageId: ReleaseImageId;
  readonly signalPlan: RuntimeSignalPlanV1;
  readonly nativeData: NativeSolidDataOperations;
  /**
   * The admitted client application image (`applicationPlan.imageId`, a program
   * envelope's `clientReleaseImageId`) and the served library namespace the projected module links
   * to. With `clientImageId` the revealed island is this document's installed client image for
   * program bindings; without it none can bind here.
   */
  readonly clientImageId?: ReleaseImageId;
  /** `execution.runtimeTracking` of the image; absent is on. */
  readonly runtimeTracking?: boolean;
  /** `execution.reactiveJournal`; the document's first reveal decides it. */
  readonly reactiveJournal?: boolean;
  /** The project release the island serves: its observation basis. */
  readonly release?: ObservationReleaseV1;
  readonly library?: Readonly<Record<string, unknown>>;
  /** Exact served library pin verified by the shell's module broker. */
  readonly libraryId?: string;
  readonly ecosystem?: import("./boot").InstalledClientEcosystem;
  /** The issued document route; null for a plan with no authored routes or an unmatched path. */
  readonly routeId: string | null;
  /** Already checked against the plan's exact client module entry and digest by the shell. */
  readonly projectedModule: unknown;
  readonly projectedModuleUrl: string;
  readonly invocation: InvocationTransportPort;
  readonly query?: object;
  readonly moduleBroker: ClientModuleBroker;
  readonly report: (diagnostic: ClientRevisionBootDiagnostic) => void;
  readonly mount: HTMLElement;
  readonly hydration: ClientRevisionHydrationV1;
  /** The same host that receives authenticated Frame responses. */
  readonly frameHost: FrameHost;
  /**
   * The shell's navigation port. With admitted route facts, the projected Router and a
   * document without the island root Frame, each server route level is its own native Frame and
   * navigation streams through this port instead of loading a document.
   */
  readonly navigation?: UiRouteNavigationPortV1;
}

export interface UiIslandRevisionHandleV1 {
  /** Runs the projected initializer exactly once and adopts the native document Frame. */
  reveal(): Readonly<{
    rootOutcome: Promise<ClientHydrationRootOutcomeV1>;
    outcome: Promise<ClientHydrationOutcomeV1>;
  }>;
  /**
   * Binding-only successor. `successorClientImageId` is B's client application image: the commit
   * passes it to program bindings as the reveal's successor; without it they stop.
   */
  prepareBindingSuccessor(
    input: Readonly<{
      predecessorImageId: ReleaseImageId;
      successorImageId: ReleaseImageId;
      successorClientImageId?: ReleaseImageId;
      signalPlan: RuntimeSignalPlanV1;
      nativeData: NativeSolidDataOperations;
      /** The successor release: the observation basis once the binding commits. */
      release?: ObservationReleaseV1;
    }>,
  ): Readonly<{ commit(): void; abort(): void; refreshRetainedQueries(): void }>;
  /**
   * The release this document runs was delivered again with a renewed server side (an applied
   * environment change): a switch with no update, so its queries with no live binding read once.
   * An island's server side is unknown (it never sets one), so the switch always reads.
   */
  followServerSide(): void;
  /** Levelled-document native navigation side, present once a per-level Router root revealed. */
  readonly navigation: UiRouteNavigationNativeV1 | undefined;
  dispose(): void;
}

/**
 * Server-owned entry: the authored client graph consists only of admitted
 * island declarations. The document root is Solid's native Frame, so there is
 * no synthetic client App registration or whole-root fallback here.
 */
export function prepareUiIslandRevision(input: UiIslandRevisionInputV1): UiIslandRevisionHandleV1 {
  if (input.plan.entry.client !== null)
    throw new TypeError("island revision requires a server-owned document root");
  if (input.signalPlan.imageId !== input.releaseImageId) {
    throw new TypeError("island signal plan names another image");
  }
  // A null route is a plan without routes or an unmatched path (the Router's default page).
  if (input.routeId !== null && !input.plan.routeIds.includes(input.routeId)) {
    throw new TypeError("island revision route differs from the issued document");
  }
  // An unmatched path's document (no route in a plan with routes) has no leaf route.
  const unmatched = input.routeId === null && input.plan.routeIds.length !== 0;
  const selectedLeafRouteId = unmatched
    ? undefined
    : (input.routeId ?? input.nativeData.router.rootRouteId);
  const browserEntryKey = input.plan.browserEntryKey;
  if (
    browserEntryKey === undefined ||
    !browserEntryKey.startsWith("assets/") ||
    input.projectedModuleUrl !== `/${browserEntryKey.slice("assets/".length)}` ||
    input.plan.modules.find((module) => module.entryKey === browserEntryKey)?.side !== "client"
  ) {
    throw new TypeError("island revision has no exact projected initializer");
  }
  const initializer = (input.projectedModule as { default?: unknown } | null | undefined)?.default;
  if (typeof initializer !== "function") throw new TypeError("projected module has no initializer");
  const projectedRouter = input.projectedModule as Partial<IslandRouterApi>;
  const hasRouter = typeof projectedRouter._$karstCreateUiRouter === "function";
  if (
    hasRouter &&
    (typeof projectedRouter._$karstDefineUiRoutes !== "function" ||
      projectedRouter._$karstUiBrowserHistory === undefined ||
      projectedRouter._$karstUiCreateBeforeLeave === undefined)
  ) {
    throw new TypeError("projected UI Router runtime is incomplete");
  }
  // The one rule host SSR and browser share. A levelled document renders each server route
  // level in its own native boundary and navigates through the coordinator; any other document
  // keeps the single island root Frame. Neither falls back to the other.
  const levelled =
    uiLevelledRouteChainV1(input.plan, input.nativeData.router, input.routeId) !== null;
  const levelApi = uiRouteNavigationApiV1(input.projectedModule);
  if (levelled && (input.navigation === undefined || levelApi === undefined)) {
    throw new TypeError(
      input.navigation === undefined
        ? "levelled UI document has no navigation coordinator"
        : "levelled UI document's projected module has no S5 Router",
    );
  }
  const clientModules = new Set(
    input.plan.modules
      .filter((module) => module.side === "client")
      .map((module) => module.entryKey),
  );
  const slots = new Map<string, string>();
  const sitesByKey = new Map(input.plan.sites.map((site) => [uiPlanSiteKeyV1(site.site), site]));
  for (const slot of input.plan.slots) {
    const site = sitesByKey.get(uiPlanSiteKeyV1(slot.component));
    if (
      site?.placement !== "client" ||
      site.client === null ||
      site.client.entryKey !== browserEntryKey ||
      !clientModules.has(site.client.entryKey)
    ) {
      throw new TypeError("UI slot has no admitted client implementation");
    }
    const address = uiNativeSlotAddressV1(slot);
    if (slots.has(address)) throw new TypeError("UI slot address is duplicated");
    slots.set(address, site.client.declarationSlot);
  }
  let state: "prepared" | "revealed" | "disposed" = "prepared";
  let store: ClientExecutionContext | undefined;
  let runtime: ReturnType<typeof createAdmittedServerOperationRuntime> | undefined;
  let patchLoader: PatchLoader | undefined;
  let singleFlight: InstalledGeneratedSingleFlight | undefined;
  let disposeRoot: (() => void) | undefined;
  let navigation: UiRouteNavigationNativeV1 | undefined;
  /** A single-root-Frame document's Router, once created; its params name the issued route. */
  let documentRouter: Partial<NativeRouterInstance> | undefined;
  let disposeLevels: (() => void) | undefined;
  /** Client application image of each host image this island installed or is revealing. */
  const clientImages = new Map<ReleaseImageId, ReleaseImageId>();
  let islandClientImage: ReturnType<typeof installIslandClientImage> | undefined;
  /**
   * The application's Helm, its own Solid root. It lives as long as this
   * island document: binding-only successors keep it; dispose (a replacement or the document's
   * end) removes it, and the shell's standalone panel takes over again.
   */
  const mountPanel = (input.projectedModule as Record<string, unknown>)[ISLAND_HELM_PANEL_EXPORT];
  let disposePanel: (() => void) | undefined;
  /** The record routes this document published last; dispose withdraws them. */
  let recordRoutes: PageRoutesV1 | undefined;
  const dispose = (): void => {
    if (state === "disposed") return;
    state = "disposed";
    disposePanel?.();
    disposePanel = undefined;
    // Program bindings stop before any island owner is torn down (no successor: a replacement).
    islandClientImage?.uninstall();
    islandClientImage = undefined;
    navigation = undefined;
    documentRouter = undefined;
    disposeRoot?.();
    disposeRoot = undefined;
    disposeLevels?.();
    disposeLevels = undefined;
    patchLoader?.dispose();
    patchLoader = undefined;
    singleFlight?.();
    singleFlight = undefined;
    store?.dispose();
    store = undefined;
    runtime?.retire();
    runtime = undefined;
    retractRecordRouteMapV1(recordRoutes);
    recordRoutes = undefined;
  };
  return Object.freeze({
    reveal() {
      if (state !== "prepared") throw new TypeError("island revision is no longer prepared");
      state = "revealed";
      try {
        // The document's first boot decides the journal, before any module installs.
        decideClientReactiveJournal(input.reactiveJournal === true);
        // The document's record routes, before any authored code renders or hydrates, so
        // links render exactly as the server rendered them from the same native rows.
        recordRoutes = publishRecordRoutesV1(input.nativeData.router);
        // The runtime owns the island's server identity cell: A's table from the revision's
        // native data (never its module) before the initializer binds a stub, B's from a
        // successor's binding.
        runtime = createAdmittedServerOperationRuntime(input.invocation, {
          identities: nativeServerIdentitiesV1(input.nativeData),
          onDiagnostic: (diagnostic) =>
            input.report({
              code: diagnostic.code,
              fault: diagnostic.fault,
              message: diagnostic.message,
              params: "params" in diagnostic ? diagnostic.params : diagnostic.repair.params,
              repairId: diagnostic.repair.id,
            }),
        });
        const refresh =
          input.query !== null &&
          typeof input.query === "object" &&
          typeof (input.query as { open?: unknown }).open === "function"
            ? (input.query as import("./live-query-refresh").LiveQueryRefreshPort)
            : undefined;
        const authoredBroker = input.moduleBroker as unknown as {
          importAuthored: ClientExecutionContext["_$import"];
        };
        store = installClientExecution(
          (request) => authoredBroker.importAuthored(request),
          {
            releaseImageId: input.releaseImageId,
            identities: runtime.identities,
            ...(refresh === undefined ? {} : { refresh, invocation: input.invocation }),
            onFault: (fault) =>
              input.report({
                code: "KST_QUERY_CAPABILITY_INVALID",
                fault: "system",
                message: fault instanceof Error ? fault.message : "managed query runtime fault",
                params: { reason: "runtime-fault" },
                repairId: "report-system-fault",
              }),
          },
          input.runtimeTracking !== false,
          input.release,
        );
        const moduleClient = Object.freeze({
          ...store,
          [ADMITTED_SERVER_OPERATION_BINDER]: runtime.bind,
          [MANAGED_ROUTER_ACTION_BINDER]: runtime.bindManagedAction,
          [MANAGED_QUERY_READ_BINDER]: managedQueryReadBinderFor(store),
          [NATIVE_ROUTER_QUERY_BINDER]: nativeRouterQueryBinderFor(store, runtime.bindQuery),
          [GENERATED_ROOT_FAULT_PORT]: containGeneratedRootFault,
          [GENERATED_ROOT_CLIENT_ONLY]: ClientOnlyAfterHydration,
        });
        const hydration = openHydrationSession(input.hydration);
        setSiteModuleUrl(input.projectedModuleUrl);
        try {
          (initializer as GeneratedClientModuleInitializer)(hydration.lower(moduleClient));
        } finally {
          setSiteModuleUrl(undefined);
        }
        // Every source key the module bound exists in its own release's table.
        const initialActions = runtime.beginManagedActionSuccessorBindings(
          runtime.identities.current(),
        );
        initialActions.abort();
        assertRetainedNativeRouterQueryBindings(store, runtime.identities.current());
        // A levelled document navigates in place, so its actions read the live admitted route at
        // acceptance. A single-root-Frame island document's route is fixed for its lifetime; a
        // location its Router places elsewhere names no route, nor does an unmatched path's. A
        // plan with no authored routes has only the root, with no params.
        const issuedRoute = (): NativeRouteChain | undefined => {
          if (selectedLeafRouteId === undefined) return undefined;
          if (input.routeId === null && !hasRouter) {
            return sendableNativeRouteChain([{ routeId: selectedLeafRouteId, params: {} }]);
          }
          if (typeof documentRouter?.match !== "function") return undefined;
          const chain = nativeRouteChainOf(documentRouter as NativeRouterInstance);
          return chain?.at(-1)?.routeId === selectedLeafRouteId ? chain : undefined;
        };
        // The projected module exports its island document's publication.
        singleFlight = installGeneratedSingleFlight(
          typeof input.projectedModule === "object" && input.projectedModule !== null
            ? Reflect.get(input.projectedModule, NATIVE_SINGLE_FLIGHT_PUBLICATION_EXPORT)
            : undefined,
          store,
          runtime,
          input.invocation,
          levelled
            ? { route: () => liveLevelRoute(navigation) }
            : {
                route: issuedRoute,
                ...(selectedLeafRouteId === undefined
                  ? {}
                  : { fixedLeafRouteId: selectedLeafRouteId }),
              },
        );
        const props: Record<string, unknown> = {};
        for (const [address, declarationSlot] of slots) {
          if (!registryForStore(store).has(declarationSlot)) {
            throw new TypeError(`UI island implementation is absent: ${declarationSlot}`);
          }
          const implementation = store._$ref(declarationSlot);
          props[address] = input.hydration.clientOnlySlots.includes(declarationSlot)
            ? clientOnly(() =>
                Promise.resolve({ default: implementation as Component<Record<string, unknown>> }),
              )
            : implementation;
        }
        // Per-level topology for a levelled document; otherwise the island root Frame inside
        // every route body, with document navigation.
        if (levelled) {
          const executing = store;
          const levels = createUiRouteLevels({
            api: levelApi,
            plan: input.plan,
            nativeData: input.nativeData,
            frameHost: input.frameHost,
            port: input.navigation!,
            slots: new Map(Object.entries(props)),
            clientComponent: (component) => {
              const site = sitesByKey.get(uiPlanSiteKeyV1(component));
              if (
                site?.placement !== "client" ||
                site.client === null ||
                site.client.entryKey !== browserEntryKey ||
                !registryForStore(executing).has(site.client.declarationSlot)
              )
                return undefined;
              return executing._$ref(site.client.declarationSlot);
            },
          });
          disposeRoot = hydration.hydrate((options) =>
            hydrate(
              () => createComponent(levels.router as () => Element, {}) as Element,
              input.mount,
              options,
            ),
          );
          navigation = levels.native;
          disposeLevels = levels.dispose;
        } else {
          // Islands mount in the adoption pass, as `hydration.outcome` and patch landing expect.
          setDeferredHydration(false);
          installServerComponents(input.frameHost);
          const serverComponents = (
            globalThis as {
              _$SC?: { impl?: (id: string, props: Record<string, unknown>) => unknown };
            }
          )._$SC;
          if (typeof serverComponents?.impl !== "function")
            throw new TypeError("native Frame installer is absent");
          const fills: Record<string, unknown> = {};
          for (const [address, component] of Object.entries(props)) {
            fills[address] = (inputs: Record<string, unknown>) => {
              return frameSlotValue(
                (component as (inputs: Record<string, unknown>) => unknown)(inputs),
              );
            };
          }
          const frame = () => serverComponents.impl!(UI_NATIVE_FRAME_ROOT_ID_V1, fills);
          const router = hasRouter
            ? islandRouter(projectedRouter as IslandRouterApi, input.nativeData, frame)
            : undefined;
          documentRouter = router;
          disposeRoot = hydration.hydrate((options) =>
            hydrate(
              () =>
                router === undefined
                  ? (frame() as Element)
                  : (createComponent(router as () => Element, {}) as Element),
              input.mount,
              options,
            ),
          );
        }
        patchLoader = createPatchLoader({
          initialImageId: input.releaseImageId,
          // An island patch names no library; one that does cannot install in this document.
          libraryReloadRequired: (m) => m.library.length !== 0,
          initialSignalPlan: input.signalPlan,
          moduleBroker: input.moduleBroker,
          report: (diagnostic) =>
            input.report({ ...diagnostic, message: `island revision ${diagnostic.code}` }),
          admittedServerOperationBinder: runtime.bind,
          managedRouterActionBinder: runtime.bindManagedAction,
          beginManagedRouterActionBindings: runtime.beginManagedActionBindings,
          beginManagedActionSuccessorBindings: runtime.beginManagedActionSuccessorBindings,
          assertNativeQuerySuccessorBindings: (identities) =>
            assertRetainedNativeRouterQueryBindings(store!, identities),
          // A binding-only commit names its host successor; program bindings know client images.
          onRevealStart: (successor) => {
            const clientImageId =
              successor === undefined ? undefined : clientImages.get(successor.imageId);
            islandClientImage?.reveal(
              successor === undefined || clientImageId === undefined
                ? undefined
                : (Object.freeze({
                    ...successor,
                    imageId: clientImageId,
                  }) satisfies ClientRevealSuccessor),
            );
          },
        });
        if (input.clientImageId !== undefined) {
          clientImages.set(input.releaseImageId, input.clientImageId);
          islandClientImage = installIslandClientImage({
            installation: store,
            loader: patchLoader,
            clientImageId: (hostImageId) => clientImages.get(hostImageId),
            library: input.library,
            libraryId: input.libraryId,
            ecosystem: input.ecosystem,
          });
        }
        // The panel mounts once the document's hydration ended (every streamed section decided),
        // so no claim is in progress, and whatever the outcome: a failed section leaves the
        // application running. A disposed island never mounts it.
        if (typeof mountPanel === "function") {
          // A panel that fails to mount leaves no embedded panel, so the shell's standalone panel
          // stays; the failure is reported, never an unhandled rejection.
          const mountEmbeddedPanel = (): void => {
            if (state !== "revealed" || disposePanel !== undefined) return;
            try {
              disposePanel = (mountPanel as IslandHelmPanelMount)(document);
            } catch (error) {
              input.report({
                code: "KST_EMBEDDED_HELM_MOUNT_FAILED",
                fault: "system",
                message: `KST_EMBEDDED_HELM_MOUNT_FAILED: Helm did not mount: ${error instanceof Error ? error.message : "uncoded failure"}`,
                params: { reason: "mount-failed" },
                repairId: "report-system-fault",
              });
            }
          };
          void hydration.outcome.then(mountEmbeddedPanel);
        }
        return Object.freeze({ rootOutcome: hydration.rootOutcome, outcome: hydration.outcome });
      } catch (error) {
        dispose();
        throw error;
      }
    },
    prepareBindingSuccessor(
      successor: Parameters<UiIslandRevisionHandleV1["prepareBindingSuccessor"]>[0],
    ) {
      if (state !== "revealed" || patchLoader === undefined || runtime === undefined) {
        throw new TypeError("island revision is not installed");
      }
      const identities = nativeServerIdentitiesV1(successor.nativeData);
      const binding = patchLoader.prepareBindingOnlySuccessor({
        predecessorImageId: successor.predecessorImageId,
        successorImageId: successor.successorImageId,
        signalPlan: successor.signalPlan,
        identities,
      });
      // A table the installed single-flight setup cannot serve refuses before any record.
      if (singleFlight !== undefined && !singleFlight.serves(identities)) {
        binding.abort();
        throw singleFlightSuccessorRefusal();
      }
      // B's server identities become current once its binding is admitted, before any record
      // applies, so island reads hydrated from B's records pair with B's table. Operations stay
      // closed until the commit; a failed commit or an abort restores A's.
      const prior = runtime.identities.peek();
      let restoreIdentities: (() => void) | undefined = runtime.identities.replace(identities);
      // Only once the loader admitted B (never the installed image): its commit names B's client image.
      if (successor.successorClientImageId === undefined)
        clientImages.delete(successor.successorImageId);
      else clientImages.set(successor.successorImageId, successor.successorClientImageId);
      let committed = false;
      return Object.freeze({
        commit() {
          try {
            binding.commit();
          } catch (error) {
            restoreIdentities?.();
            restoreIdentities = undefined;
            if (store !== undefined) revalidateChangedNativeQuerySources(store, identities, prior);
            throw error;
          }
          committed = true;
          // B's identities stay current. A Router cache entry of a query whose source reference
          // changed holds A's answer; reload it as a CSR successor does.
          restoreIdentities = undefined;
          if (store !== undefined) revalidateChangedNativeQuerySources(store, prior, identities);
          // The island's code is unchanged; only the release it serves, and so its basis, moves.
          const observation = compiledObservationOf(store);
          if (observation !== undefined) {
            observation.staging(successor.release, () => observation.commit(observation.begin()));
          }
          // Retained links read the successor's record routes in place (no remount).
          recordRoutes = publishRecordRoutesV1(successor.nativeData.router);
        },
        abort() {
          // A's table is current again even when the binding's abort throws.
          try {
            binding.abort();
          } finally {
            const restored = restoreIdentities !== undefined;
            restoreIdentities?.();
            restoreIdentities = undefined;
            committed = false;
            // A query read while B's table was current re-reads under A's, as a commit's does.
            if (restored && store !== undefined)
              revalidateChangedNativeQuerySources(store, identities, prior);
          }
        },
        refreshRetainedQueries() {
          if (!committed || store === undefined)
            throw new TypeError("island query refresh has no committed binding");
          refreshRetainedNativeRouterQueries(store);
        },
      });
    },
    followServerSide() {
      if (state === "revealed" && store !== undefined)
        followManagedQueryServerSide(store, undefined);
    },
    get navigation() {
      return navigation;
    },
    dispose,
  });
}
