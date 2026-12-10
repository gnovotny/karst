/**
 * The preview overlay's mount (follow the stream): a component of an open agent preview that no
 * page mounts, rendered with the props the shell gives it into an element the shell owns.
 *
 * The component runs in an interpreter instance of its own, created here from the candidate the
 * preview installed (`agentPreviewCandidate`) as a program mount creates its instance
 * (`createClientInterpreterInstance`), and disposed with the overlay. The page's instance takes
 * no part: nothing is entered, classified or retired there. What the two share is native code:
 * the Solid kernel, the installed libraries, the document and its styles.
 *
 * What rests on the instance being separate:
 * - Budget and failure. Its module initialization and every entry run on its own meters: the
 *   record's activation budget for the modules, {@link PREVIEW_OVERLAY_RESOURCES} for the
 *   component and whatever it schedules. A throw, an abort or a refused construct of its own
 *   code stops this instance, and its `onFailure` closes the overlay; a page caller that meets
 *   it gets an ordinary throw (`ABORT_OWNERS`, `shared-client-adapter.ts`). A page function its
 *   code calls (one the page put on `globalThis`) runs as the page's own entry, on the page's
 *   budget, and can stop the page's instance. No diagnostic channel is given to it.
 * - Lifetime. Closing disposes the instance (owners and cleanups run) and clears the timers,
 *   intervals and animation frames it set. A callback it handed the browser (a timer, a frame, a
 *   listener, a microtask) closes the overlay when it throws, and does nothing after the close;
 *   its Promises count as handled. Only the browser holds those callbacks. Any other function of
 *   the overlay that page code calls (one a module top level put on `globalThis`) throws to that
 *   caller as page code's own call would, and refuses once the overlay is closed.
 * - Module state. It evaluates its own records of the slot's module and the modules that module
 *   imports ({@link closureOf}), on its budget, with the stand-ins below; no other module of the
 *   page runs again, and the page's module state is never read or written. A module whose top
 *   level cannot run under them gives no overlay, nor does one whose top level adds, replaces
 *   or removes an own property of `globalThis` (put back at once, {@link restoreGlobals}).
 * - Data. Its cross-host cells are stand-ins that reject: no server operation is sent, a read
 *   included, and the page's own transport is unchanged. The Router's `query`, `liveQuery`,
 *   `action`, `formAction` and `revalidate` are stand-ins in its code too ({@link standInsOf}):
 *   a query or action it declares rejects when called and never reaches the Router, so the
 *   Router's query cache, action registry and response handling (a redirect) see nothing of it.
 * - Compiled project modules. It binds none (an external import refuses), so their state is not
 *   shared either: a record that imports one has no overlay.
 * - Navigation. Its root carries no context of the page but a Router value per installed Router
 *   library: the page Router's with a navigator that does nothing and submissions and leave
 *   guards of its own, so location, params and matches answer for the current address and
 *   `useNavigate`, `<Navigate>` and a search-param setter change nothing. `createRouter` and
 *   `fileRoutes` are stand-ins: a Router it renders shows nothing and installs nothing. Without
 *   a mounted route level it carries no Router value, and a component that reads one throws.
 *   The project's own providers are not there either.
 *
 * It is not observed (`runtimeTracking` off), so no render report or page observation lists it.
 * Ambient browser authority is the relaxed profile's, less the calls its own host call stands in
 * for: `console.error` and `console.warn` answer nothing (the page's event log does not hear
 * them); `fetch` other than GET or HEAD rejects; `Storage` writes, `History` and `Location`
 * navigation, `window.open`, `sendBeacon` and `BroadcastChannel.postMessage` do nothing. A
 * property write (`location.href =`, `document.cookie =`, a global) reaches the page.
 */
import { InterpError } from "@karst/nf-interpreter/evaluator";
import type { DecodedNfUnitV1, MeteredResourcePosture } from "@karst/nf-core";
import { workEnd, workStart } from "@karst/crypto/work";

import { agentPreviewCandidate, type PreparedApplicationClient } from "../application-client";
import {
  createClientInterpreterInstance,
  isClientInterpreterAbort,
  prepareInterpreterInstanceFromUnits,
  receivedInterpretedUnitOf,
  type ClientInterpreterInstance,
} from "../shared-client-adapter";
import type { ClientExecutionContext } from "./install";
import { registryForStore } from "./registry";

/** How an overlay ended without its caller's dispose. */
export type PreviewOverlayEndV1 = "failed" | "aborted" | "ended";

export interface PreviewOverlayRequestV1 {
  /** The component's entry slot, `<path>#<name>`. */
  readonly slot: string;
  readonly props: Readonly<Record<string, unknown>>;
  /** The shell's element the output is rendered into; emptied when the overlay ends. */
  readonly into: Element;
  /**
   * The overlay ended without the caller's dispose: `failed`, its code threw; `aborted`, it met an
   * abort (its budget ran out, a construct refused); `ended`, its preview ended. Called once,
   * never inside the mount call.
   */
  readonly closed: (reason: PreviewOverlayEndV1) => void;
}

/**
 * The overlay instance's budget for the entries of one browser task (the component's render, its
 * effects, a timer it set): a twentieth of the page's. A component that needs more with empty
 * props (a loop empty values never end) is not shown. Its modules initialize under the record's
 * own activation budget, as they do when the page boots them.
 */
export const PREVIEW_OVERLAY_RESOURCES: MeteredResourcePosture = Object.freeze({
  fuel: 50_000,
  allocation: 50_000,
  deadlineMs: 250,
  nfMetering: "deterministic",
});

const refusal = (): Error => new Error("a preview overlay sends no server operation");
/** A call of a server operation in the overlay's instance: it rejects. */
const refusedOperation = (): Promise<never> => Promise.reject(refusal());

type Namespace = Readonly<Record<string, unknown>>;
interface Owner {
  _context?: Record<PropertyKey, unknown>;
}

/**
 * The installed Router libraries, those exporting their context (`RouterContext`, patched): each
 * one's context id and its leave-guard constructor.
 */
function routersOf(
  libraries: Iterable<Namespace>,
): readonly { readonly id: symbol; readonly beforeLeave: () => unknown }[] {
  const found: { readonly id: symbol; readonly beforeLeave: () => unknown }[] = [];
  for (const namespace of libraries) {
    const context = Object.hasOwn(namespace, "RouterContext")
      ? (namespace["RouterContext"] as { readonly id?: unknown } | null | undefined)
      : undefined;
    const beforeLeave = namespace["createBeforeLeave"];
    if (typeof context?.id === "symbol")
      found.push({
        id: context.id,
        beforeLeave:
          typeof beforeLeave === "function" ? (beforeLeave as () => unknown) : () => ({}),
      });
  }
  return found;
}

/** A name a Router declaration gives itself: its second argument, a string or `{ name }`. */
const nameOf = (options: unknown): string =>
  typeof options === "string"
    ? options
    : typeof (options as { readonly name?: unknown } | null | undefined)?.name === "string"
      ? (options as { readonly name: string }).name
      : "";
/**
 * A Router query the overlay declares: every call rejects. Its keys are no query's of the page,
 * so native code that revalidates by key (`withLiveRefresh`) finds nothing in the Router's cache.
 */
const queryStandIn = (_source: unknown, options?: unknown): unknown => {
  const key = `preview-overlay:${nameOf(options)}`;
  return Object.assign((): Promise<never> => refusedOperation(), {
    key,
    keyFor: (...args: unknown[]): string => key + JSON.stringify(args),
  });
};
/** A Router action the overlay declares: every call rejects, and no registry holds its url. */
const actionStandIn = (_source: unknown, options?: unknown): unknown => {
  const url = `https://action/preview-overlay/${nameOf(options)}`;
  const action: object = Object.assign((): Promise<never> => refusedOperation(), {
    url,
    base: url,
    toString: (): string => url,
    with: (): object => action,
    onSubmit: (): object => action,
    onSettled: (): object => action,
  });
  return action;
};
const ROUTER_STAND_INS: Readonly<
  Record<string, Readonly<Record<string, (...args: never[]) => unknown>>>
> = Object.freeze({
  "@solidjs/router": Object.freeze({
    query: queryStandIn,
    liveQuery: queryStandIn,
    action: actionStandIn,
    formAction: actionStandIn,
    revalidate: (): Promise<void> => Promise.resolve(),
    // A Router the overlay renders mounts nothing: no second Router listens on the document.
    createRouter: () => (): undefined => undefined,
  }),
  "@solidjs/router/fs": Object.freeze({ fileRoutes: (): readonly never[] => [] }),
});
/**
 * The Router exports the overlay's code calls through a stand-in, by host value: a named import's
 * value, and each listed member of a namespace import (`import * as R`), whose member call reaches
 * the same value.
 */
function standInsOf(
  prepared: PreparedApplicationClient,
): Map<unknown, (...args: never[]) => unknown> {
  const found = new Map<unknown, (...args: never[]) => unknown>();
  for (const row of prepared.record.hostBindings) {
    const table = Object.hasOwn(ROUTER_STAND_INS, row.specifier)
      ? ROUTER_STAND_INS[row.specifier]!
      : undefined;
    if (table === undefined) continue;
    const value = prepared.values[row.slot];
    if (row.exportName !== "*") {
      if (Object.hasOwn(table, row.exportName)) found.set(value, table[row.exportName]!);
      continue;
    }
    if (typeof value !== "object" || value === null) continue;
    for (const [name, standIn] of Object.entries(table))
      if (Object.hasOwn(value, name)) found.set((value as Namespace)[name], standIn);
  }
  return found;
}

/**
 * The candidate narrowed to the import closure of the module at `path`: its own instance
 * evaluates those modules only, never one of the page's other modules. Follows each unit's
 * internal bindings, initialization dependencies, literal `import()` targets and interpreted
 * external targets; keeps the host bindings and call grants of those modules.
 */
function closureOf(prepared: PreparedApplicationClient, path: string): PreparedApplicationClient {
  const { record } = prepared;
  const paths = new Set(record.units.map((unit) => unit.path));
  const targets = new Map(record.externalTargets.map((row) => [row.slot, row]));
  const units = new Map<string, DecodedNfUnitV1>();
  const slots = new Set<string>();
  const environment = new Set<string>();
  const pending = [path];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (units.has(next) || !paths.has(next)) continue;
    const decoded = receivedInterpretedUnitOf(prepared, next)!;
    units.set(next, decoded);
    const { unit } = decoded;
    for (const binding of unit.bindings) {
      if (binding.kind === "internal-cell") pending.push(binding.to.modulePath);
      else if (binding.kind === "external-export") {
        slots.add(binding.slot);
        const target = targets.get(binding.slot);
        if (target !== undefined) pending.push(target.targetModulePath);
      }
    }
    for (const row of unit.environment) environment.add(row.localSlot);
    pending.push(...unit.initDependencies, ...unit.dynamicImports.map((row) => row.modulePath));
  }
  return prepareInterpreterInstanceFromUnits({
    recordId: prepared.recordId,
    record: Object.freeze({
      ...record,
      units: record.units.filter((row) => units.has(row.path)),
      entries: record.entries.filter((row) => units.has(row.modulePath)),
      externalTargets: record.externalTargets.filter((row) => slots.has(row.slot)),
      initialization: record.initialization.filter((row) => units.has(row)),
      hostBindings: record.hostBindings.filter((row) => environment.has(row.slot)),
      callGrants: record.callGrants.filter((row) => units.has(row.from.modulePath)),
    }),
    units,
    library: prepared.library,
    values: prepared.values,
    libraries: prepared.libraries,
  });
}

/** The own properties of `globalThis`, by key, as they stand. */
function globalsNow(): Map<PropertyKey, PropertyDescriptor> {
  const found = new Map<PropertyKey, PropertyDescriptor>();
  for (const key of Reflect.ownKeys(globalThis))
    found.set(key, Reflect.getOwnPropertyDescriptor(globalThis, key)!);
  return found;
}
/**
 * Puts back every own property of `globalThis` that changed since `before` (added, replaced or
 * removed): true when one had. A module top level of the overlay that wrote one would otherwise
 * replace the page's value for good.
 */
function restoreGlobals(before: ReadonlyMap<PropertyKey, PropertyDescriptor>): boolean {
  let changed = false;
  const seen = new Set<PropertyKey>();
  for (const key of Reflect.ownKeys(globalThis)) {
    seen.add(key);
    const was = before.get(key);
    const now = Reflect.getOwnPropertyDescriptor(globalThis, key)!;
    if (was === undefined) {
      changed = true;
      Reflect.deleteProperty(globalThis, key);
    } else if (!Object.is(was.value, now.value) || was.get !== now.get || was.set !== now.set) {
      changed = true;
      Reflect.defineProperty(globalThis, key, was);
    }
  }
  for (const [key, was] of before)
    if (!seen.has(key)) {
      changed = true;
      Reflect.defineProperty(globalThis, key, was);
    }
  return changed;
}

/** How a browser API takes a callback it calls later, as an outermost entry. */
type Scheduler = "timeout" | "interval" | "frame" | "task" | "listener" | "unlisten";

/** The browser's callback APIs as they stand when an overlay mounts, by function. */
function schedulersNow(): ReadonlyMap<unknown, Scheduler> {
  const scope = globalThis as unknown as Record<string, unknown>;
  const target = EventTarget.prototype;
  const rows: (readonly [unknown, Scheduler])[] = [
    [scope["setTimeout"], "timeout"],
    [scope["setInterval"], "interval"],
    [scope["requestAnimationFrame"], "frame"],
    [scope["queueMicrotask"], "task"],
    [scope["requestIdleCallback"], "task"],
    [target.addEventListener, "listener"],
    [target.removeEventListener, "unlisten"],
  ];
  return new Map(rows.filter(([value]) => typeof value === "function"));
}

const writeRefusal = (): Error => new Error("a preview overlay sends no write");
/**
 * Browser writes a call with made-up values must not make, as they stand when an overlay mounts,
 * each with what the overlay's call answers instead.
 */
function writesNow(): ReadonlyMap<unknown, () => unknown> {
  const scope = globalThis as unknown as Record<string, Record<string, unknown> | undefined>;
  const nothing = (): undefined => undefined;
  const rows: (readonly [unknown, () => unknown])[] = [];
  const members = (owner: Record<string, unknown> | undefined, names: readonly string[]) => {
    for (const name of names) rows.push([owner?.[name], nothing]);
  };
  const prototype = (name: string) =>
    (scope[name] as { readonly prototype?: Record<string, unknown> } | undefined)?.prototype;
  members(prototype("Storage"), ["setItem", "removeItem", "clear"]);
  members(prototype("History"), ["pushState", "replaceState", "go", "back", "forward"]);
  members(scope["location"], ["assign", "replace", "reload"]);
  members(prototype("BroadcastChannel"), ["postMessage"]);
  rows.push([scope["open"], () => null]);
  rows.push([prototype("Navigator")?.["sendBeacon"], () => false]);
  return new Map(rows.filter(([value]) => typeof value === "function"));
}

/** A `fetch` call's method: its init's, else its `Request`'s, else GET. */
function methodOf(args: readonly unknown[]): string {
  const init = args[1] as { readonly method?: unknown } | null | undefined;
  if (typeof init?.method === "string") return init.method.toUpperCase();
  return typeof Request === "function" && args[0] instanceof Request
    ? args[0].method.toUpperCase()
    : "GET";
}

/**
 * Mount `request.slot` of the store's open agent preview into `request.into` and answer its
 * dispose. Undefined, mounting nothing, when no agent preview is open or its candidate has no such
 * entry. An overlay the store already runs ends first (`ended`).
 */
export function mountPreviewOverlay(
  installation: ClientExecutionContext,
  request: PreviewOverlayRequestV1,
): (() => void) | undefined {
  const store = installation._$clientStore;
  const candidate = store === undefined ? undefined : agentPreviewCandidate(store);
  if (candidate === undefined) return undefined;
  if (!candidate.prepared.view.entries.some((entry) => entry.entryId === request.slot))
    return undefined;
  const started = workStart();
  const { web } = candidate.prepared;

  let closed = false;
  let failure: "failed" | "aborted" | undefined;
  let instance: ClientInterpreterInstance | undefined;
  let disposeRender: (() => void) | undefined;
  /** The overlay's timers and animation frames, cleared when it closes. */
  const timeouts = new Set<ReturnType<typeof setTimeout>>();
  const intervals = new Set<ReturnType<typeof setInterval>>();
  const frames = new Set<number>();
  const close = (reason?: PreviewOverlayEndV1): void => {
    if (closed) return;
    closed = true;
    candidate.disown(ended);
    for (const id of timeouts) clearTimeout(id);
    for (const id of intervals) clearInterval(id);
    for (const id of frames) cancelAnimationFrame(id);
    try {
      try {
        disposeRender?.();
      } finally {
        instance?.dispose();
      }
    } catch {
      // A cleanup's throw is the overlay's own.
    }
    request.into.replaceChildren();
    if (reason !== undefined) request.closed(reason);
  };
  const ended = (): void => close("ended");
  const failed = (cause: unknown): void => {
    if (failure !== undefined || closed) return;
    failure = isClientInterpreterAbort(cause) ? "aborted" : "failed";
    // Not inside the instance's entry, a Solid boundary's run or the mount call.
    queueMicrotask(() => close(failure));
  };
  // An earlier overlay of this preview ends here, before this one's modules run.
  candidate.own(ended);

  /**
   * A callback the overlay hands the browser to call later: a throw closes the overlay and goes
   * no further (the browser would report it as the page's error); after the close it does
   * nothing. Only the browser holds it, so no page code ever calls it.
   */
  const scheduled = (callback: unknown, done?: () => void): unknown =>
    typeof callback !== "function"
      ? callback
      : function (this: unknown, ...args: unknown[]): unknown {
          done?.();
          if (closed) return undefined;
          try {
            return Reflect.apply(callback, this, args);
          } catch (error) {
            failed(error);
            return undefined;
          }
        };
  /** Each listener the overlay added and the callback the browser holds for it. */
  const listeners = new WeakMap<object, unknown>();
  const schedulers = schedulersNow();
  const writes = writesNow();
  /**
   * The overlay's host calls (its own `invokeHost`; the page's instance runs none of this): the
   * Router stand-ins, browser callbacks held by `scheduled`, and stand-ins for the writes its
   * made-up values must not make (`writesNow`, `fetch` other than GET or HEAD, `console.error`
   * and `console.warn`).
   */
  const invokeHost = (
    callable: Function,
    outbound: readonly unknown[],
    invoke: () => unknown,
  ): unknown => {
    // The call's own outbound array, which `invoke` applies as it then stands.
    const args = outbound as unknown[];
    const standIn = standIns.get(callable);
    if (standIn !== undefined) return Reflect.apply(standIn, undefined, args);
    // Read when called: the page's event log replaces these.
    const scope = globalThis as unknown as {
      readonly console?: { readonly error?: unknown; readonly warn?: unknown };
      readonly fetch?: unknown;
    };
    if (callable === scope.console?.error || callable === scope.console?.warn) return undefined;
    if (callable === scope.fetch) {
      const method = methodOf(args);
      return method === "GET" || method === "HEAD" ? invoke() : Promise.reject(writeRefusal());
    }
    const write = writes.get(callable);
    if (write !== undefined) return write();
    switch (schedulers.get(callable)) {
      case "timeout": {
        let id: ReturnType<typeof setTimeout> | undefined;
        args[0] = scheduled(args[0], () => timeouts.delete(id!));
        id = invoke() as ReturnType<typeof setTimeout>;
        timeouts.add(id);
        return id;
      }
      case "interval": {
        args[0] = scheduled(args[0]);
        const id = invoke() as ReturnType<typeof setInterval>;
        intervals.add(id);
        return id;
      }
      case "task":
        args[0] = scheduled(args[0]);
        return invoke();
      case "frame": {
        let id = 0;
        args[0] = scheduled(args[0], () => frames.delete(id));
        id = invoke() as number;
        frames.add(id);
        return id;
      }
      case "listener": {
        const listener = args[1];
        if (typeof listener === "function") {
          let held = listeners.get(listener);
          if (held === undefined) listeners.set(listener, (held = scheduled(listener)));
          args[1] = held;
        }
        return invoke();
      }
      case "unlisten": {
        const listener = args[1];
        if (typeof listener === "function") args[1] = listeners.get(listener) ?? listener;
        return invoke();
      }
      default:
        return invoke();
    }
  };

  // The cross-host cells of the overlay's instance, one per row (an interpreter refuses a cell
  // that serves two rows): every call rejects.
  const cells = new Map<string, () => Promise<never>>();
  let standIns = new Map<unknown, (...args: never[]) => unknown>();
  let routers: readonly { readonly id: symbol; readonly beforeLeave: () => unknown }[] = [];
  try {
    // Only the slot's module and what it imports: none of the page's other modules runs again.
    const prepared = closureOf(
      candidate.prepared,
      request.slot.slice(0, request.slot.lastIndexOf("#")),
    );
    standIns = standInsOf(prepared);
    routers = routersOf(prepared.libraries.values());
    const { executionId } = prepared.execution;
    // Module top levels run as the instance is created: a global one writes is put back, and the
    // component is not shown.
    const globals = globalsNow();
    const created = createClientInterpreterInstance({
      web,
      execution: prepared.execution,
      hostRegistry: prepared.registry,
      runtimeTracking: false,
      ...(prepared.sourceOrigins === undefined ? {} : { sourceOrigins: prepared.sourceOrigins }),
      view: prepared.view,
      profile: { ...prepared.profile, invocationResources: PREVIEW_OVERLAY_RESOURCES },
      identity: { activationId: `${executionId}:preview-overlay`, revisionId: executionId },
      invokeHost,
      resolveEnvironment: () => {
        throw new InterpError("KST_INTERPRETER_EVALUATION_INVALID", "unqualified environment slot");
      },
      resolveExternal: () => {
        throw new InterpError(
          "KST_INTERPRETER_EVALUATION_INVALID",
          "a preview overlay binds no compiled project module",
        );
      },
      resolveCrossHost: (slot) => {
        let cell = cells.get(slot);
        if (cell === undefined) cells.set(slot, (cell = () => refusedOperation()));
        return cell;
      },
      onRefused: () => undefined,
      onFailure: ({ cause }) => failed(cause),
      ownPromise: (promise) => void promise.then(undefined, () => undefined),
    });
    if (created.ok) instance = created.instance;
    else failed(created.failure.cause);
    if (restoreGlobals(globals))
      failed(new Error("a module of the preview overlay wrote a global as it loaded"));
  } catch (error) {
    failed(error);
  }
  const running = failure === undefined ? instance : undefined;
  if (running === undefined) {
    workEnd("client-runtime.preview-overlay.mount", started);
    return () => close();
  }
  try {
    // The page's Router value, read from its innermost mounted route level.
    const route = registryForStore(installation).routeOwner() as Owner | undefined;
    disposeRender = web.runWithOwner(null, () =>
      web.render(() => {
        const self = web.getOwner() as Owner;
        const context: Record<PropertyKey, unknown> = { ...self._context };
        for (const { id, beforeLeave } of routers) {
          const router = route?._context?.[id];
          if (typeof router !== "object" || router === null) continue;
          context[id] = Object.create(router, {
            navigatorFactory: { value: () => () => undefined },
            submissions: { value: web.createSignal([], { ownedWrite: true }) },
            beforeLeave: { value: beforeLeave() },
            _owner: { value: self },
          }) as object;
        }
        self._context = context;
        return running.view(request.slot, { ...request.props });
      }, request.into),
    );
  } catch (error) {
    // Outside the view's own boundary: as a render error.
    failed(error);
  }
  workEnd("client-runtime.preview-overlay.mount", started);
  return () => close();
}
