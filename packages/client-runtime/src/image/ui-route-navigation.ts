/**
 * Native Router navigation over admitted route-level Frames.
 *
 * Router owns matching, layout retention, transitions and history. Each server route level is a
 * branded `serverRouteComponent` whose call asks the shell for the admitted delivery of that
 * level and binds the level's native Frame to its address. The shell owns the delivery protocol,
 * intent order and settlement; this module owns only the native side: the Router config, the
 * Frames host, record application and retirement at that host.
 *
 * The four Router overrides:
 * - History policy: a custom `history` whose `set` gives a redirect hop the history policy of the
 *   navigation it belongs to. Router counts a user navigation made while another is pending as that
 *   one's hop and gives it the pending policy; a navigation confirmed during a new user event (a
 *   trusted click, auxclick, pointerup, keydown, keyup or submit: an anchor click or a handler's
 *   `navigate()`) or a traversal starts its own policy instead. A navigation outside any user event
 *   while one is pending is an authored redirect and inherits (Router's rule); so does one inside a
 *   synthetic or non-input event. A navigation Router answers without a write (it already heads to
 *   that value and state) leaves nothing pending. The residual bound: a programmatic `navigate()`
 *   from a timer or promise while a navigation is pending is indistinguishable from a redirect and
 *   inherits the pending navigation's policy.
 * - No link preloading. Router next.38+ preloads nothing unless `preloadLinks` names a
 *   strategy, so the config omits it.
 * - `__SOLID_SERVER_COMPONENTS__` stays undefined. Router next.39+ intercepts a POST form under
 *   `actionBase` without a registered action only when it is true, and then submits through the
 *   plain server-functions client, outside the managed transport. Managed actions are created in
 *   the browser image, which registers their URLs and installs Router's form handler.
 * - Level render: the level `render` is a Karst copy of Router's `serverRouteComponent` render (Router
 *   `2.0.0-next.40` `src/serverRouteComponent.ts`, COPY then ADAPT) that routes a current
 *   delivery's authored Frame error record to the nearest authored `<Errored>` (with none, the
 *   delivery fails as an application fault instead of halting the root). Router has no public
 *   hook; the copy is installed on Router's own brand, found by its symbol description
 *   `solid-router.serverRoute` (`uiServerRouteBrandV1`, pinned by test).
 * - Retirement: the source fed to native Frames is errored (never closed: rc.10+ answers a clean
 *   end of a started Frame with native error records) and the host drops every later record of a
 *   retired delivery, then purges an address no mounted Frame or live delivery still uses.
 */
import {
  createComponent,
  createMemo,
  createSignal,
  dynamicComponent,
  flatten,
  getOwner,
  onCleanup,
  onSettled,
  runWithOwner,
} from "solid-js";
import {
  applyFrameResponse,
  installServerComponents,
  setDeferredHydration,
  type createFrameHost,
} from "@solidjs/web/frames";
import {
  UiPlanError,
  uiNativeSlotAddressV1,
  uiPlanSiteKeyV1,
  uiRouteLevelFrameIdV1,
  type NativeSolidDataOperations,
  type UiPlanV1,
  type UiRouteV1,
} from "@karst/atlas";

import { boundaryOf } from "../claimant-boundary";
import { authoredErrorBoundaryAt } from "../component-error-handoff";
import { mountRouteLevel } from "./chain";
import { imageBoundaryKey } from "./solid-boundary";

type FrameHost = ReturnType<typeof createFrameHost>;
type FrameChunk = Parameters<FrameHost["apply"]>[0];

interface UiNavigationUrlV1 {
  readonly pathname: string;
  readonly search: string;
}

/** One server route level Router renders: this level's Router-derived params only. */
interface UiRouteLevelRequestV1 {
  readonly routeId: string;
  /** Sorted keys; parameters Router left unmatched are omitted. */
  readonly params: Readonly<Record<string, string>>;
  /** The route declares a `search` schema: its address also depends on host-validated search. */
  readonly search: boolean;
  /** First evaluation of a newly-created native route render; live re-evaluations leave it false. */
  readonly firstRender?: boolean;
}

/** The shell side, called by this module. Plain functions: shell and runtime are separate bundles. */
export interface UiRouteNavigationPortV1 {
  /**
   * Called synchronously from Router's leave guard after authored `useBeforeLeave` listeners
   * accepted the navigation. `stream` lets Router render it; `document` means the shell took the
   * document path (and Router must not render it).
   */
  intent(
    input: Readonly<{
      url: UiNavigationUrlV1;
      replace: boolean;
      scroll: boolean;
      traversal: boolean;
    }>,
  ): "stream" | "document";
  /**
   * The Frame address this level renders. Synchronous for the adopted bootstrap document; otherwise
   * it resolves once the level's current delivery painted (or completed). A pre-application failure
   * rejects only when an authored error owner covers the level (`errorOwned`); otherwise the shell
   * takes the document path and the call never settles. A call the current destination no longer
   * needs never settles.
   */
  level(request: UiRouteLevelRequestV1): string | Promise<string>;
  /**
   * Router rendered this level at this Frame address (a bare call, such as a preload, never
   * reports). Each render reports an address once and releases it exactly once: on a rebind to
   * another address or on disposal. Renders of one level may overlap.
   */
  mounted(routeId: string, address: string): void;
  /** One render of the level stopped showing this address (rebound, or its Router owner disposed). */
  released(routeId: string, address: string): void;
  /** Router settled at this location: it wrote history, or a traversal committed. */
  presented(url: UiNavigationUrlV1): void;
  /** Router's only browser history writer runs inside this call, so the document guard admits it. */
  writeHistory(write: () => void): void;
}

interface UiRouteLevelMatchV1 {
  readonly routeId: string;
  readonly params: Readonly<Record<string, string>>;
  readonly render: UiRouteV1["render"];
  readonly search: boolean;
  /** False for `unbound` and for a client level whose implementation this image lacks. */
  readonly streamable: boolean;
}

/** One admitted level delivery flowing into its native Frame address. */
interface UiNativeLevelDeliveryV1 {
  /** Resolves when the first visible record reached the host, or at completion; rejects on failure. */
  readonly firstApplied: Promise<void>;
  /** Resolves after every record was applied; rejects when the source failed. Never settles once retired. */
  readonly applied: Promise<void>;
  /** An authored Frame error record of this delivery was applied (not a completed level). */
  readonly errored: boolean;
  /**
   * Rejects when this delivery's error record reached a level no authored `<Errored>` encloses:
   * the error is never thrown to the root (that halts reactivity); the shell fails the delivery
   * as an application fault instead. Never settles otherwise.
   */
  readonly unowned: Promise<never>;
  /** Synchronous: later records drop at the host, the source errors, and an unused store purges. */
  retire(): void;
}

/** The native side, driven by the shell. */
export interface UiRouteNavigationNativeV1 {
  /** Router's own chain for a pathname, root to leaf; null when Router matches nothing. */
  match(pathname: string): readonly UiRouteLevelMatchV1[] | null;
  deliver(
    input: Readonly<{ routeId: string; address: string; records: AsyncIterable<string> }>,
  ): UiNativeLevelDeliveryV1;
  /** Run once the reactive work in flight has settled. */
  afterSettled(fn: () => void): void;
  /**
   * Re-resolve a mounted level Router keeps (same route and params): a level that failed before
   * application stays in its error owner until a newer attempt binds it again.
   */
  rerender(routeId: string): void;
  /**
   * An authored error owner (`<Errored>`) encloses this level's current render, so a
   * pre-application refusal thrown under the level lands in it. False when the level is not
   * rendered, or only Karst infrastructure boundaries enclose it.
   */
  errorOwned(routeId: string): boolean;
}

/**
 * Whether an authored error boundary collects errors thrown under `owner`. An error travels up the
 * boundary chain the owner's context names (`catchStatus`: `_context[BOUNDARY]`, then `_parent`).
 * The first error boundary Karst did not create decides it: Karst's component boundaries hand
 * errors on and are skipped, its system boundaries (the generated Helm root, a program view root)
 * answer false, and a retained child's forwarder (`claimant-boundary.ts`) has no status type
 * (`component-error-handoff.ts`).
 */
export function uiAuthoredErrorOwnerV1(owner: ReturnType<typeof getOwner>): boolean {
  return owner !== null && authoredErrorBoundaryAt(boundaryOf(imageBoundaryKey(), owner));
}

/** The projected module's `_$karstUiLevelRouter`: Router exports from the image's ecosystem module. */
type RouterApi = Readonly<{
  createRouter: (config: unknown) => ((props: Record<string, unknown>) => unknown) & {
    match(
      url: string,
    ): readonly Readonly<{ params: Record<string, string | undefined>; info?: unknown }>[];
  };
  defineRoutes: (routes: readonly unknown[]) => unknown;
  browserHistory: () => RouterHistory;
  createBeforeLeave: () => LeaveGuard;
  serverRouteComponent: (source: (...args: never[]) => unknown) => object;
}>;

interface RouterHistory {
  get(): Readonly<{ value: string; state?: unknown }>;
  set(next: LocationWrite): void;
  init?(notify: (value?: unknown) => void): () => void;
  readonly utils?: { readonly beforeLeave?: { current?: unknown } } & Record<string, unknown>;
}
interface LocationWrite {
  readonly value: string;
  readonly replace?: boolean;
  readonly scroll?: boolean;
  readonly state?: unknown;
  /** Router's hop count: 1 a navigation, n > 1 its (n - 1)th redirect hop, -1 the browser moved. */
  readonly _navigation?: number;
}
interface LeaveGuard {
  subscribe(listener: unknown): () => void;
  confirm(
    to: string | number,
    options?: Readonly<{ replace?: boolean; scroll?: boolean }>,
  ): boolean;
}
interface ServerRouteBrand {
  call: unknown;
  render: (args: () => ServerRouteArgs, routeProps: { readonly children?: unknown }) => unknown;
}
interface ServerRouteArgs {
  readonly params: Readonly<Record<string, string | undefined>>;
  readonly search?: unknown;
}

const BRAND_DESCRIPTION = "solid-router.serverRoute";
/** Native dynamic/Frames component binding protocol (pinned by the route navigation tests). */
const COMPONENT_BINDING = Symbol.for("solid.component-binding");

/**
 * Router's private brand on a `serverRouteComponent()` result: exactly one own symbol described
 * `solid-router.serverRoute` holding `{ call, render }`. Router mounts a branded level through
 * `brand.render(args, routeProps)`. Throws when a Router upgrade changed that shape (level render pin).
 */
export function uiServerRouteBrandV1(component: object): ServerRouteBrand {
  const symbols = Object.getOwnPropertySymbols(component).filter(
    (symbol) => symbol.description === BRAND_DESCRIPTION,
  );
  const brand =
    symbols.length === 1 ? (component as Record<symbol, unknown>)[symbols[0]!] : undefined;
  if (
    brand === null ||
    typeof brand !== "object" ||
    typeof (brand as ServerRouteBrand).render !== "function" ||
    !Object.hasOwn(brand, "call")
  ) {
    throw new TypeError(
      "Router serverRouteComponent brand changed; S5 level error routing is unavailable",
    );
  }
  return brand as ServerRouteBrand;
}

/**
 * A Frame slot's value for an adopted document, rendered while Frames' evaluate window is open.
 * Frames (rc.15 `claimRender`) claims an adopted slot in two windows with two claim owners: it
 * evaluates the slot's value, then inserts it. Client content in a slot is lazy: a `_$ref`
 * component returns an accessor whose body runs on first read under the owner it was called in,
 * and a nested level's `children` is Router's outlet, a keyed `Show` whose value is the client
 * level's accessor. Read first by the insert, that body ran during the insert window outside its
 * claim owner: hydration cloned fresh nodes and left the server nodes unclaimed (KST_HYDRATION_FAILED). This
 * memo resolves `value` as the insert would (`flatten`), but inside the evaluate window, so
 * the bodies claim there; the insert then places the claimed nodes. Every Karst value handed to a
 * native Frame slot (island fills, level `children`) goes through it. `value` is produced once by
 * the caller: Router's `children` getter creates a new outlet per read, so reading it inside this
 * memo would re-create the level on every re-run. Transparent: native SSR has no such owner.
 */
export function frameSlotValue(value: unknown): unknown {
  if (typeof value !== "function" && !Array.isArray(value)) return value;
  return createMemo(() => flatten(value), { transparent: true });
}

function canonicalParams(
  params: Readonly<Record<string, string | undefined>>,
): Readonly<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const name of Object.keys(params).sort()) {
    const value = params[name];
    if (typeof value === "string") result[name] = value;
  }
  return Object.freeze(result);
}

function urlOf(value: string): UiNavigationUrlV1 {
  const url = new URL(value, globalThis.location?.href ?? "http://localhost/");
  return Object.freeze({ pathname: url.pathname, search: url.search === "?" ? "" : url.search });
}

/** Router's `search` schema slot: pass the raw query through, so Router re-calls exactly these levels. */
const PASS_SEARCH = Object.freeze({
  "~standard": Object.freeze({
    version: 1,
    vendor: "karst",
    validate: (value: unknown) => ({ value }),
  }),
});

function frameBytes(encoder: TextEncoder, record: string): Uint8Array {
  const bytes = encoder.encode(record);
  if (bytes.length > 0xffffffff) throw new RangeError("native Frame record exceeds its bound");
  const prefix = encoder.encode(`;0x${bytes.length.toString(16).padStart(8, "0")};`);
  const framed = new Uint8Array(prefix.length + bytes.length);
  framed.set(prefix);
  framed.set(bytes, prefix.length);
  return framed;
}

interface DeliveryState {
  readonly routeId: string;
  readonly address: string;
  readonly version: number;
  retired: boolean;
  errored: boolean;
  painted: boolean;
  controller?: ReadableStreamDefaultController<Uint8Array>;
  paint?: () => void;
  /** Rejects the delivery's `unowned` promise (once). */
  unowned?: (error: Error) => void;
}

export interface UiRouteLevelsInputV1 {
  /** `uiRouteNavigationApiV1(projectedModule)`. */
  readonly api: unknown;
  readonly plan: UiPlanV1;
  readonly nativeData: NativeSolidDataOperations;
  readonly frameHost: FrameHost;
  readonly port: UiRouteNavigationPortV1;
  /** Native slot address → implementation, the same table an island document hands its root Frame. */
  readonly slots: ReadonlyMap<string, unknown>;
  /** A client route component by its admitted site, or undefined when this image lacks it. */
  readonly clientComponent: (site: NonNullable<UiRouteV1["component"]>) => unknown;
  /** Whether the browser dispatched an event (`isTrusted`); jsdom tests replace it. */
  readonly trusted?: (event: Event) => boolean;
}

/**
 * History policy: event types whose trusted dispatch is user input that may start a navigation's
 * own policy.
 */
const USER_INPUT_EVENTS: ReadonlySet<string> = new Set([
  "click",
  "auxclick",
  "pointerup",
  "keydown",
  "keyup",
  "submit",
]);

/**
 * The projected module's level Router (`_$karstUiLevelRouter`) when it carries every export
 * levelled navigation needs.
 */
export function uiRouteNavigationApiV1(projectedModule: unknown): unknown {
  const candidate = (projectedModule as { _$karstUiLevelRouter?: unknown } | null | undefined)
    ?._$karstUiLevelRouter as Partial<Record<keyof RouterApi, unknown>> | null | undefined;
  return typeof candidate?.createRouter === "function" &&
    typeof candidate.defineRoutes === "function" &&
    typeof candidate.browserHistory === "function" &&
    typeof candidate.createBeforeLeave === "function" &&
    typeof candidate.serverRouteComponent === "function"
    ? candidate
    : undefined;
}

/**
 * Build the per-level Router and its native navigation side. The returned `router` is the
 * Router component to hydrate; `native` is handed to the shell once the root committed.
 */
export function createUiRouteLevels(input: UiRouteLevelsInputV1): Readonly<{
  router: (props: Record<string, unknown>) => unknown;
  native: UiRouteNavigationNativeV1;
  /** The guarded Frame host installed into `_$SC`: every Frame response of this document goes through it. */
  host: FrameHost;
  /** The document's Router root disposed: end live sources and drop per-address state. */
  dispose(): void;
}> {
  const api = input.api as RouterApi;
  if (uiRouteNavigationApiV1({ _$karstUiLevelRouter: api }) === undefined) {
    throw new TypeError("projected UI Router runtime lacks S5 navigation exports");
  }
  const routes = input.plan.routes;
  if (routes === undefined) throw new TypeError("UI plan has no admitted route facts");
  const facts = new Map(routes.map((route) => [route.routeId, route]));
  const port = input.port;
  const nativeHost = input.frameHost;
  const slotsBySite = new Map(input.plan.slots.map((slot) => [uiPlanSiteKeyV1(slot.site), slot]));

  // ---------------------------------------------------------------- guarded native host
  /** Per address, its latest level delivery: versions are monotone, older ones are stale. */
  const deliveries = new Map<string, DeliveryState>();
  const errors = new Map<string, ReturnType<typeof createSignal<Error | undefined>>>();
  /** The delivery whose authored error record the level currently shows. */
  const errorOwner = new Map<string, DeliveryState>();
  const levelError = (routeId: string) => {
    let signal = errors.get(routeId);
    if (signal === undefined)
      errors.set(
        routeId,
        (signal = createSignal<Error | undefined>(undefined, { ownedWrite: true })),
      );
    return signal;
  };
  const renders = new Map<string, ReturnType<typeof createSignal<number>>>();
  const renderCount = (routeId: string) => {
    let signal = renders.get(routeId);
    if (signal === undefined)
      renders.set(routeId, (signal = createSignal(0, { ownedWrite: true })));
    return signal;
  };
  /** Router level → the owner of its latest live render. */
  const levelOwners = new Map<string, NonNullable<ReturnType<typeof getOwner>>>();
  const clearLevelError = (routeId: string, owner?: DeliveryState): void => {
    if (owner !== undefined && errorOwner.get(routeId) !== owner) return;
    errorOwner.delete(routeId);
    if (errors.get(routeId)?.[0]() !== undefined) levelError(routeId)[1](undefined);
  };
  const rootOf = (id: string): string => {
    const dot = id.indexOf(".");
    return dot === -1 ? id : id.slice(0, dot);
  };
  const purge = (address: string): void => {
    if (nativeHost.get(address) !== undefined) return;
    const latest = deliveries.get(address);
    if (latest !== undefined && !latest.retired) return;
    // Frameless unregister deletes the address's resident store (native store delete).
    nativeHost.unregister(address);
  };
  const host: FrameHost = Object.create(nativeHost);
  host.apply = (chunk: FrameChunk): void => {
    const latest = deliveries.get(rootOf(chunk.id));
    const version = typeof chunk.version === "number" ? chunk.version : 0;
    // Once this runtime delivered an address, only its latest live delivery writes it: a record of
    // an older or retired delivery (including the native error sweep of a cleanly ended source),
    // or of a version it never issued, never reaches a Frame or its store.
    if (latest !== undefined && (version !== latest.version || latest.retired)) return;
    const state = latest;
    // The level render alone owns a level's own error record. The native host never receives it:
    // Frames rethrows a landed Frame error from the level binding's landing memo, which would
    // bypass the level render and, under no authored `<Errored>`, halt reactivity
    // (REACTIVITY_HALTED) instead of failing the delivery as an application fault. The native Frame
    // stays as it was before the record; the batch's other records still apply.
    const records = (chunk as { r?: Record<string, unknown> }).r;
    if (
      state !== undefined &&
      records !== undefined &&
      Object.hasOwn(records, ":error") &&
      chunk.id === state.address
    ) {
      const { ":error": failure, ...others } = records;
      state.errored = true;
      const message = (failure as { message?: unknown } | undefined)?.message;
      errorOwner.set(state.routeId, state);
      levelError(state.routeId)[1](
        new Error(typeof message === "string" ? message : "UI route level render failed"),
      );
      if (Object.keys(others).length > 0) nativeHost.apply({ ...chunk, r: others } as FrameChunk);
    } else {
      nativeHost.apply(chunk);
    }
    // `data` is response-scoped data, not content: Router next.39+ opens a level with its `links` record.
    if (state !== undefined && chunk.type !== "start" && chunk.type !== "data" && !state.painted) {
      state.painted = true;
      state.paint?.();
    }
  };
  host.unregister = (id: string, frame?: Parameters<FrameHost["unregister"]>[1]): void => {
    nativeHost.unregister(id, frame);
    if (
      frame !== undefined &&
      nativeHost.get(id) === undefined &&
      deliveries.get(id)?.retired === true
    )
      purge(id);
  };
  // Islands mount in the adoption pass, as `hydration.outcome` and patch landing expect.
  setDeferredHydration(false);
  installServerComponents(host);
  const registry = (globalThis as { _$SC?: { r?: (id: string, address: string) => unknown } })._$SC;
  if (typeof registry?.r !== "function") throw new TypeError("native Frame installer is absent");
  const bindingFor = (routeId: string, address: string): unknown =>
    registry.r!(uiRouteLevelFrameIdV1(routeId), address);

  // ---------------------------------------------------------------- level components
  // A level's islands and a client level are bare `_$ref` mounts wherever Router places them, so
  // each starts its own root instance (`chain.ts` "Root instances") and never keys under a client
  // layout's authored chain.
  const levelSlots = (route: UiRouteV1, frameAddress: () => string): Record<string, unknown> => {
    const props: Record<string, unknown> = {};
    for (const site of route.slots) {
      const slot = slotsBySite.get(uiPlanSiteKeyV1(site));
      const address = slot === undefined ? undefined : uiNativeSlotAddressV1(slot);
      if (slot === undefined || address === undefined || !input.slots.has(address)) {
        throw new TypeError("UI route level names a slot outside the admitted island table");
      }
      const component = input.slots.get(address);
      props[address] = (inputs: Record<string, unknown>) => {
        // Frames updates a retained slot's props and address in place. Only its exact admitted
        // identity invalidates this memo; ordinary input updates remain reactive in the same body.
        // Both bookkeeping owners are transparent: native island SSR has no corresponding owners.
        const identity = createMemo(
          () => {
            let entity: string | null = null;
            if (slot.key === "entity") {
              const selector = slot.entityKey;
              if (selector === undefined) throw new UiPlanError("reference", "frame-slot-key");
              let value = inputs[selector.input];
              for (const part of selector.path) {
                if (value === null || typeof value !== "object" || !Object.hasOwn(value, part)) {
                  throw new UiPlanError("reference", "frame-slot-key");
                }
                value = Reflect.get(value, part);
              }
              if (
                typeof value !== "string" &&
                !(typeof value === "number" && Number.isFinite(value))
              ) {
                throw new UiPlanError("reference", "frame-slot-key");
              }
              entity = `${typeof value === "string" ? "s" : "n"}:${value}`;
            }
            return JSON.stringify(["island", frameAddress(), address, entity]);
          },
          { transparent: true },
        );
        return frameSlotValue(
          createMemo(
            () =>
              mountRouteLevel(component as object, identity(), () =>
                createComponent(component as never, inputs as never),
              ),
            { transparent: true },
          ),
        );
      };
    }
    return props;
  };
  const serverLevel = (route: UiRouteV1): unknown => {
    // Preserve native dynamic's same-component address rebinding. Its accessor names the actual
    // Frame render, including validated search, while Router may already be chasing another URL.
    const nativeFrame = registry.r!(uiRouteLevelFrameIdV1(route.routeId), "") as (
      props: Record<string, unknown>,
      address: () => string,
    ) => unknown;
    const mountFrame = (props: Record<string, unknown>, address: () => string): unknown =>
      nativeFrame(
        Object.defineProperties(levelSlots(route, address), {
          children: { enumerable: true, get: () => props.children },
        }),
        address,
      );
    // The call is Router's `brand.call`: it keeps Router's own keysFor/preload surface. Router
    // preloads nothing; a call outside the current destination never settles in the shell.
    const call = (args: ServerRouteArgs): unknown => {
      const address = port.level({
        routeId: route.routeId,
        params: canonicalParams(args.params),
        search: route.search,
      });
      return typeof address === "string"
        ? bindingFor(route.routeId, address)
        : address.then((selected) => bindingFor(route.routeId, selected));
    };
    const component = api.serverRouteComponent(call as (...args: never[]) => unknown);
    const brand = uiServerRouteBrandV1(component);
    // COPY: Router next.40 serverRouteComponent `render` — `dynamicComponent` lands the call's
    // binding (a same-function binding keeps its mounted instance and rebinds its address) and the
    // outlet is `children`. ADAPT: a current delivery's authored Frame error record throws
    // under this level's owner into the nearest authored <Errored>; release reports the level's
    // disposal. Router's GET preload hand-off (`handOffPreloads`) is not copied: nothing preloads.
    brand.render = (args, routeProps) => {
      // Only a rendered level is mounted (a bare call, such as a preload, never is), and only the
      // latest resolution of a still-mounted level reports its address.
      let sequence = 0;
      let live = true;
      let reported: string | undefined;
      const owner = getOwner();
      if (owner !== null) levelOwners.set(route.routeId, owner);
      const [rendered] = renderCount(route.routeId);
      const View = dynamicComponent(() => {
        rendered();
        const current = ++sequence;
        const address = port.level({
          routeId: route.routeId,
          params: canonicalParams(args().params),
          search: route.search,
          firstRender: current === 1,
        });
        const bind = (selected: string): unknown => {
          // One live registration per render: a rebind to another address releases the previous one.
          if (live && current === sequence && selected !== reported) {
            const previous = reported;
            port.mounted(route.routeId, (reported = selected));
            if (previous !== undefined) port.released(route.routeId, previous);
          }
          const binding = bindingFor(route.routeId, selected);
          if (route.slots.length === 0) return binding;
          return Object.assign(
            (props: Record<string, unknown>) => mountFrame(props, () => selected),
            {
              [COMPONENT_BINDING]: { component: mountFrame, address: selected },
            },
          );
        };
        return (typeof address === "string" ? bind(address) : address.then(bind)) as never;
      });
      onCleanup(() => {
        live = false;
        if (levelOwners.get(route.routeId) === owner) levelOwners.delete(route.routeId);
        clearLevelError(route.routeId);
        if (reported !== undefined) port.released(route.routeId, reported);
      });
      const view = createComponent(
        View as never,
        Object.defineProperties(
          {},
          {
            children: { enumerable: true, get: () => frameSlotValue(routeProps.children) },
          },
        ) as never,
      );
      const [error] = levelError(route.routeId);
      return createMemo(() => {
        const failed = error();
        if (failed === undefined) return view;
        // The nearest authored <Errored> takes it. Without one the throw would reach the root
        // and halt reactivity over stale DOM; the delivery fails as an application fault instead.
        if (owner !== null && uiAuthoredErrorOwnerV1(owner)) throw failed;
        errorOwner.get(route.routeId)?.unowned?.(failed);
        return view;
      });
    };
    return component;
  };
  const unavailable = (routeId: string) => () => {
    throw new TypeError(`UI route level ${routeId} is not streamable in this image`);
  };
  // A client level is a bare `_$ref` mount, so it starts a root instance. Router re-creates it when
  // its layout re-runs (a patch of the layout re-reads `props.children`); its root is keyed by its
  // own route match, route id and the canonical values of the params its pattern names
  // (`UiRouteV1.params`; Router's `params` also hold its children's), so that successor reclaims
  // the level's nested state and a different match resets (`chain.ts` "Root instances").
  const clientLevel =
    (route: UiRouteV1, component: unknown) =>
    (props: Readonly<{ params: Readonly<Record<string, string | undefined>> }>): unknown =>
      mountRouteLevel(
        component as object,
        JSON.stringify([
          route.routeId,
          canonicalParams(
            Object.fromEntries(route.params.map((name) => [name, props.params[name]])),
          ),
        ]),
        () => createComponent(component as never, props as never),
      );
  const componentOf = new Map<string, unknown>();
  const streamable = new Map<string, boolean>();
  for (const route of routes) {
    if (route.render === "server") {
      componentOf.set(route.routeId, serverLevel(route));
      streamable.set(route.routeId, true);
    } else if (route.render === "client") {
      const component =
        route.component === null ? undefined : input.clientComponent(route.component);
      componentOf.set(
        route.routeId,
        component === undefined ? unavailable(route.routeId) : clientLevel(route, component),
      );
      streamable.set(route.routeId, component !== undefined);
    } else if (route.render === "outlet") {
      streamable.set(route.routeId, true);
    } else {
      componentOf.set(route.routeId, unavailable(route.routeId));
      streamable.set(route.routeId, false);
    }
  }

  // ---------------------------------------------------------------- Router config
  const rows = new Map(input.nativeData.router.routes.map((row) => [row.routeId, row]));
  const childIds = new Set(input.nativeData.router.routes.flatMap((row) => row.children));
  const route = (id: string): unknown => {
    const row = rows.get(id);
    const fact = facts.get(id);
    if (row === undefined || fact === undefined)
      throw new TypeError("UI route level is absent from native data or plan");
    const component = componentOf.get(id);
    return {
      path: row.pathContract,
      info: { _$karstRouteId: row.routeId },
      ...(fact.search && fact.render === "server" ? { search: PASS_SEARCH } : {}),
      ...(component === undefined ? {} : { component }),
      ...(row.children.length === 0 ? {} : { children: row.children.map(route) }),
    };
  };
  const roots = input.nativeData.router.routes
    .filter((row) => !childIds.has(row.routeId))
    .map((row) => route(row.routeId));
  if (roots.length === 0) throw new TypeError("UI island Router has no root route");

  const base = api.browserHistory();
  const slot = base.utils?.beforeLeave;
  if (slot === undefined || slot === null || typeof slot !== "object") {
    throw new TypeError("Router browser history has no leave-guard slot");
  }
  const currentUrl = (): UiNavigationUrlV1 => urlOf(globalThis.location.href);
  /** The history policy of the navigation Router is chasing now; its hops write with it. */
  let policy: Readonly<{ replace: boolean; scroll: boolean }> | undefined;
  /** An accepted navigation has not written history yet (Router may count the next as its hop). */
  let pending = false;
  /** Where the pending navigation heads (value and state), as Router's no-op rule reads it. */
  let heading: Readonly<{ value: string; state: unknown }> | undefined;
  const trusted = input.trusted ?? ((event: Event) => event.isTrusted);
  /** The user event that already started a navigation: a second one inside it is a hop. */
  let consumed: unknown;
  const settled = (fn: () => void): void => {
    runWithOwner(null, () => onSettled(fn));
  };
  const history: RouterHistory = {
    ...base,
    get: () => base.get(),
    set(next: LocationWrite): void {
      const target = urlOf(next.value);
      const hop = (next._navigation ?? 0) > 1;
      const write =
        hop && policy !== undefined
          ? { ...next, replace: policy.replace, scroll: policy.scroll }
          : next;
      pending = false;
      heading = undefined;
      port.writeHistory(() => base.set(write));
      port.presented(target);
    },
    ...(base.init === undefined
      ? {}
      : {
          init: (notify: (value?: unknown) => void) =>
            base.init!((value?: unknown) => {
              notify(value);
              settled(() => port.presented(currentUrl()));
            }),
        }),
  };
  const leave = api.createBeforeLeave();
  slot.current = Object.freeze({
    subscribe: (listener: unknown) => leave.subscribe(listener),
    confirm(
      to: string | number,
      options?: Readonly<{ replace?: boolean; scroll?: boolean }>,
    ): boolean {
      // Authored useBeforeLeave listeners decide first, including forced retries.
      if (!leave.confirm(to, options)) return false;
      const traversal = typeof to === "number";
      const url = traversal ? currentUrl() : urlOf(to as string);
      const own = { url, replace: options?.replace === true, scroll: options?.scroll ?? true };
      const verdict = port.intent({ ...own, traversal });
      if (verdict === "document") {
        pending = false;
        heading = undefined;
        return traversal;
      }
      // Router writes nothing when it already heads to this value and state (a same-URL click):
      // the navigation ends here and leaves nothing pending.
      const state = (options as { state?: unknown } | undefined)?.state;
      const headed = heading ?? base.get();
      if (!traversal && to === headed.value && state === headed.state) return true;
      // History policy: a navigation confirmed inside a user input event it did not already start
      // (a click, a handler's navigate()) or a traversal carries its own policy even when Router
      // counts it as a pending navigation's hop; otherwise only a navigation with nothing pending
      // does.
      const event = (globalThis as { event?: unknown }).event;
      const user =
        event instanceof Event &&
        event !== consumed &&
        USER_INPUT_EVENTS.has(event.type) &&
        trusted(event);
      if (user) consumed = event;
      if (user || traversal || !pending)
        policy = Object.freeze({ replace: own.replace, scroll: own.scroll });
      // A traversal never writes history; its landing redirect is a fresh navigation for Router.
      pending = !traversal;
      heading = traversal ? undefined : Object.freeze({ value: to as string, state });
      return true;
    },
  });
  const router = api.createRouter({
    routes: api.defineRoutes(roots),
    history,
    // A Router given a history restores scroll only when asked.
    scrollRestoration: true,
  });

  const native: UiRouteNavigationNativeV1 = Object.freeze({
    match(pathname: string): readonly UiRouteLevelMatchV1[] | null {
      const matches = router.match(pathname);
      if (matches.length === 0) return null;
      const chain: UiRouteLevelMatchV1[] = [];
      for (const match of matches) {
        const routeId = (match.info as { _$karstRouteId?: unknown } | undefined)?._$karstRouteId;
        const fact = typeof routeId === "string" ? facts.get(routeId) : undefined;
        if (fact === undefined) return null;
        chain.push(
          Object.freeze({
            routeId: fact.routeId,
            params: canonicalParams(match.params),
            render: fact.render,
            search: fact.search,
            streamable: streamable.get(fact.routeId) === true,
          }),
        );
      }
      return Object.freeze(chain);
    },
    deliver(
      delivery: Readonly<{ routeId: string; address: string; records: AsyncIterable<string> }>,
    ): UiNativeLevelDeliveryV1 {
      const version = (deliveries.get(delivery.address)?.version ?? 0) + 1;
      const state: DeliveryState = {
        routeId: delivery.routeId,
        address: delivery.address,
        version,
        retired: false,
        errored: false,
        painted: false,
      };
      deliveries.set(delivery.address, state);
      // A new delivery of this level replaces the routed error of its predecessor.
      clearLevelError(delivery.routeId);
      const iterator = delivery.records[Symbol.asyncIterator]();
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>(
        {
          start(controller) {
            state.controller = controller;
          },
          async pull(controller) {
            if (state.retired) return;
            let next: IteratorResult<string>;
            try {
              next = await iterator.next();
            } catch (error) {
              if (!state.retired) controller.error(error);
              return;
            }
            if (state.retired) return;
            if (next.done === true) controller.close();
            else controller.enqueue(frameBytes(encoder, next.value));
          },
        },
        { highWaterMark: 0 },
      );
      let paint!: () => void;
      let refuse!: (error: unknown) => void;
      const firstApplied = new Promise<void>((resolve, reject) => {
        paint = resolve;
        refuse = reject;
      });
      state.paint = paint;
      const unowned = new Promise<never>((_resolve, reject) => {
        state.unowned = (error) => {
          state.unowned = undefined;
          if (!state.retired) reject(error);
        };
      });
      unowned.catch(() => undefined);
      const applied = applyFrameResponse(
        new Response(stream, { headers: { "X-Frame-Stream": delivery.address } }),
        host,
        { version },
      ).then(
        () => {
          if (state.retired) return new Promise<void>(() => undefined);
          paint();
          return undefined;
        },
        (error: unknown) => {
          if (state.retired) return new Promise<void>(() => undefined);
          refuse(error);
          throw error;
        },
      );
      firstApplied.catch(() => undefined);
      applied.catch(() => undefined);
      return Object.freeze({
        firstApplied,
        applied,
        get errored() {
          return state.errored;
        },
        unowned,
        retire(): void {
          if (state.retired) return;
          state.retired = true;
          // Error, never close: a clean end of a started Frame writes native error records (rc.10+).
          try {
            state.controller?.error(new DOMException("superseded", "AbortError"));
          } catch {
            /* already closed */
          }
          // Its routed error leaves with it: a later mount of the level starts clean.
          clearLevelError(state.routeId, state);
          purge(delivery.address);
        },
      });
    },
    afterSettled: settled,
    rerender(routeId: string): void {
      const [count, setCount] = renderCount(routeId);
      setCount(count() + 1);
    },
    errorOwned(routeId: string): boolean {
      const owner = levelOwners.get(routeId);
      return owner !== undefined && uiAuthoredErrorOwnerV1(owner);
    },
  });
  return Object.freeze({
    router: router as (props: Record<string, unknown>) => unknown,
    native,
    host,
    dispose(): void {
      for (const state of deliveries.values()) {
        if (state.retired) continue;
        state.retired = true;
        try {
          state.controller?.error(new DOMException("disposed", "AbortError"));
        } catch {
          /* already closed */
        }
      }
      deliveries.clear();
      errorOwner.clear();
      levelOwners.clear();
    },
  });
}
