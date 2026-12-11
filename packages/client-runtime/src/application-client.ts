import {
  addRouterNavigationProbeV1,
  APPLICATION_NAVIGATE_EVENT,
  routeLevelParamNamesV1,
  deriveInterpreterStateCorrespondenceFromRecordsV1,
  type ClientDiagnosticParams,
  type InterpreterRecordCorrespondenceV1,
  type InterpreterStateCorrespondenceV1,
  type AuthoredSiteOperationPairV1,
  type NfRecordId,
  type NfUnitId,
  type ObservationReleaseV1,
  type SlotId,
} from "@karst/atlas";
import { hashCanonicalId } from "@karst/crypto";
import { workCount, workTimed } from "@karst/crypto/work";
import {
  InterpError,
  type InterpreterDeclarationRef,
  type RelaxedSourceOccurrence,
} from "@karst/nf-interpreter/evaluator";
import {
  childAt,
  declarationLocalNames,
  localLiteralCandidateV1,
  type DecodedNfUnitV1,
  type NfRecordV1,
  type LocalLiteralSlotV1,
  type LocalLiteralValueV1,
} from "@karst/nf-core";
import { Block, ComponentDecl } from "@karst/nf-core/nodes";
import { createTransportQuery } from "@karst/server-operation";
import { ClaimantBoundary } from "./claimant-boundary";
import { contextLedgerOf, retargetContexts } from "./context-retarget";
import { ClientExecutionError, failureDetail } from "./execution-error";
import type {
  NativeRouterNotFoundDepsV1,
  nativeRouterNotFoundV1,
} from "./image-shared/native-router-not-found";
import {
  createClientInterpreterInstance,
  interpretedMountSiteOf,
  isPreparedInterpreterInstance,
  interpreterCauseFault,
  prepareInterpreterInstanceFromUnits,
  previewUnitBindingsOf,
  receivedInterpretedUnitOf,
  type InterpretedLibraryNamespace,
  type ClientInterpreterInstance,
  type ClientInterpreterUpdateDiagnostic,
  type ClientInterpreterUpdateResult,
  type ClientInterpreterPreparedUpdate,
  type ClientInterpreterUpdateTransaction,
  type ClientComponentRunScope,
  type PreparedInterpreterInstance,
} from "./shared-client-adapter";
import type { InterpretedSlotPorts, InterpretedSlotSuccessor } from "./interpreted-slot-successor";
import { routerActionJournal, type RouterActionJournal } from "./router-action-registry";
import {
  interpretedAttachmentRegistryV1,
  type InterpretedAttachmentBaseV1,
  type InterpretedAttachmentRegistryV1,
} from "./interpreted-attachment-registry";
import {
  PROVISIONAL_OBSERVATION_SOURCE,
  projectObservationSource,
  type ObservationSource,
  type PageObservationRuntime,
} from "./page-observation";

/** One prepared instance of a store's graph, installed from an issuer record (`installInterpreterInstance`). */
export type PreparedApplicationClient = PreparedInterpreterInstance;

/**
 * Where the slot body rendering an interpreted entry is placed (the client registry's
 * `SlotPlacement`, restated: this package does not import the client executor).
 */
export interface ClientPlacement {
  /** Stable for one placement across its placing body's re-runs; the slot node for a bare mount. */
  readonly key: string | object;
  /** The slot node claiming the placement now. */
  readonly node: object;
  /** The placing node and its body run: two claims of one key from one run are two calls of one site. */
  readonly run: readonly [placing: object | undefined, pass: number];
  /** Heard once when `node` leaves its placing body, with how long `key` stays claimable. */
  readonly onRelease: (listener: (release: "hold" | "settle" | "dispose") => void) => void;
  /** How the call mounted the slot node: its own use, a Router's route level, or another call. */
  readonly mount: "use" | "route" | "other";
}

export interface ClientStore {
  /** The default "page not found" an interpreted `createRouter` returns its Router through. */
  readonly routerNotFound: typeof nativeRouterNotFoundV1;
  /**
   * Generated file pages and a `createRouter` table's declared components enter the native
   * slot/route mount path, including interpreted entries.
   */
  readonly fileRouteComponent?: (
    slot: SlotId,
    key: readonly string[],
    /** The params of the level's own match (`routeLevelParamNamesV1`); undefined: all of them. */
    params: readonly string[] | undefined,
  ) => (props: unknown) => unknown;
  /** `execution.runtimeTracking` of the installed image; absent is on. */
  readonly runtimeTracking?: boolean;
  /** The page's runtime observation; present only while tracking. */
  readonly observation?: PageObservationRuntime;
  readonly hostDiagnostic?: import("./shared-client-adapter").ClientInterpreterHostDiagnosticReader;
  /** Publishes a contained component failure on the installed client's diagnostic channel. */
  readonly onComponentError?: (declaration: string, cause: unknown) => void;
  /** A component run starts: its earlier contained failure is no longer current. */
  readonly onComponentRun?: (declaration: string) => void;
  /**
   * Publishes an interpreted call into a closure of a retired component run (`onRetiredCall` of the
   * adapter): `declaration` the component whose run created it.
   */
  readonly onRetiredCall?: (refusal: unknown, declaration: string) => void;
  /** Publishes the stop of an instance that already rendered: its root unmounts, so the page shows nothing else. */
  readonly onStopped?: (
    diagnostic: import("./shared-client-adapter").ClientInterpreterStopCauseDiagnostic,
  ) => void;
  readonly identity?: object;
  readonly onDispose?: (dispose: () => void) => void;
  readonly currentPlacement?: () => ClientPlacement | undefined;
  /**
   * Hold a released view until a successor run reclaims it (the returned cancel) or the next
   * sweep; with `untilSettled`, at the latest until the current reactive pass settles.
   */
  readonly holdUntilSweep?: (dispose: () => void, untilSettled: boolean) => () => void;
  /** Open an actual native root with the current provider context and a store-owned lifetime. */
  readonly runOwned?: <T>(run: (dispose: () => void) => T) => T;
  /** The client's managed query read capability, for interpreted component reads. */
  readonly managedQueryReads?: ClientManagedQueryReads;
  /**
   * Define an agent preview's added interpreted entry slots with their bodies (`installPreview`),
   * owned by the preview: a release adds them. A slot the displaced preview handed over stays
   * defined, now owned by this one. The result withdraws each one no release has reserved or
   * landed and no successor preview took since, as a patch removal does.
   */
  readonly previewSlots?: (bodies: ReadonlyMap<SlotId, unknown>) => () => void;
}
/** The store's managed query capability (`managed-query-read.ts`) as interpreted reads use it. */
export interface ClientManagedQueryReads {
  /** Validate one unit's read plans as a batch: one opener per plan (`managedQueryReadBinderFor`). */
  readonly bind: (plans: unknown) => readonly (() => unknown)[];
  /** The query id of a public query a native query binding correlated; undefined for any other value. */
  readonly queryIdOf: (value: unknown) => string | undefined;
  /** Register a query read no row classifies, under the current owner until its cleanup. */
  readonly registerUnclassified: () => void;
  /**
   * Park the empty query entries the reads of these owner slots hold; the result finishes. With
   * `readAgain: "unsettled"`, the finish reads again those a successor's read took whose read is
   * in flight or failed (`QueryRuntime.beginSubscriberReplacement`).
   */
  readonly beginReplacement: (
    ownerSlots: readonly string[],
    options?: { readonly readAgain?: "unsettled" },
  ) => () => void;
}
export interface ClientGraphTransaction {
  apply(): void;
  commit(): void;
  abort(): void;
}
export interface ClientUsage {
  readonly phase: "initialization" | "render" | "callback" | "read";
  readonly fuel: number;
  readonly allocation: number;
}
export interface ApplicationClientInstance {
  readonly view: (entry: string, props: unknown) => unknown;
  readonly read: (modulePath: string, localName: string) => unknown;
  readonly lastUpdate: ClientInterpreterUpdateResult | undefined;
  readonly usage: readonly ClientUsage[];
  readonly dispose: () => void;
}
/** Existing native readonly query binding, supplied by the admitted compiler owner. */
export interface ApplicationNativeQueryBinding {
  readonly modulePath: string;
  readonly declarationNodeId: string;
  readonly callNodeId: string;
  readonly constructor: Function;
  /** The installed `withLiveRefresh` export wrapping the query, if any; it is called at the declaration node. */
  readonly liveRefresh?: Function;
  /** Receives the declaration's public query: the wrapped value when `liveRefresh` is present. */
  readonly correlate: (query: unknown) => void;
}
/** A module-level Router action declaration and the managed binding its constructor call receives as its source. */
export interface ApplicationNativeActionBinding {
  readonly modulePath: string;
  readonly declarationNodeId: string;
  readonly callNodeId: string;
  readonly constructor: Function;
  readonly source: Function;
}
/**
 * One bound managed query read row of a unit (`NfQueryReadRowV1`): a component's query read, which
 * the host opens through the store's capability at its first call in each component run.
 */
export interface ApplicationNativeReadBinding {
  /** The read's position (`interpretedReadKey`): its module, its component declaration's id and its path below it. */
  readonly key: string;
  /** Value role (`createMemo(q)`): the index of the argument the query is passed as. Undefined: a call. */
  readonly argument: number | undefined;
  readonly queryId: string;
  /** The module and component declaration whose live instances run the read. */
  readonly modulePath: string;
  readonly component: string;
  /** The read's owner slot, `${modulePath}#${component}`. */
  readonly ownerSlot: string;
  /** The row the read is bound from: an unchanged signature keeps a run's open read. */
  readonly signature: string;
  /** A zero-parameter contract: a value-role read drops the arguments its host calls it with. */
  readonly zeroParameter: boolean;
  /** Open the managed read under the current Solid owner; it disposes with that owner. */
  readonly open: () => unknown;
}
/**
 * One unit's transport cells. A native query reference is module-local and only the module of its
 * owner slot binds it, so each unit contributes only the queries and actions it declares and the
 * graph joins every contribution of one prepared instance.
 */
export interface ApplicationClientContribution {
  readonly resolveCrossHost: ((slot: string) => unknown) | undefined;
  readonly nativeQueries: readonly ApplicationNativeQueryBinding[];
  readonly nativeActions: readonly ApplicationNativeActionBinding[];
}
type Contributions = ReadonlyMap<string, ApplicationClientContribution>;
const queriesOf = (contributions: Contributions): ApplicationNativeQueryBinding[] =>
  [...contributions.values()].flatMap((row) => row.nativeQueries);
const actionsOf = (contributions: Contributions): ApplicationNativeActionBinding[] =>
  [...contributions.values()].flatMap((row) => row.nativeActions);
/**
 * Each unit's bound read rows, by unit id. A read's key holds its component declaration's content
 * id, which a code change moves while the rows stay equal, so the bindings are a unit's own (its
 * id covers its code and rows), not its transport cells'.
 */
type ReadBindings = ReadonlyMap<NfUnitId, readonly ApplicationNativeReadBinding[]>;
const NO_READS: ReadBindings = new Map();
const readListOf = (reads: ReadBindings): ApplicationNativeReadBinding[] =>
  [...reads.values()].flat();
const readIndexOf = (reads: ReadBindings): ReadonlyMap<string, ApplicationNativeReadBinding> =>
  new Map(readListOf(reads).map((binding) => [binding.key, binding]));

/**
 * The position key of a component read: its module, its module-level component declaration's
 * content id and the child index path from that declaration to the read. A retained closure
 * evaluates its predecessor's root, where the declaration may sit at another index; its content id
 * and the path below it are the same, so the key is.
 */
export function interpretedReadKey(
  modulePath: string,
  declarationId: string,
  below: readonly number[],
): string {
  return `${modulePath}\n${declarationId}\n${below.join(".")}`;
}
const READ_SITE_KEYS = new WeakMap<RelaxedSourceOccurrence, string>();
/** `interpretedReadKey` of an evaluated call's read site, once per site. */
function readSiteKey(site: RelaxedSourceOccurrence): string {
  let key = READ_SITE_KEYS.get(site);
  if (key === undefined) {
    key = interpretedReadKey(
      site.modulePath,
      childAt(site.root, site.path[0]!).id,
      site.path.slice(1),
    );
    READ_SITE_KEYS.set(site, key);
  }
  return key;
}
/** A run's flag that it registered an unclassified read. */
const UNCLASSIFIED = "unclassified";

/**
 * Bind one query read made in a component run (D2 of the interpreted single-flight plan). A read
 * with a row opens its managed read once per run, under the run's owner, and the call reads
 * through it; a public query read with no row registers the run as holding an unclassified read,
 * so an action answers directly. `args` is the evaluator's own outbound array: a value-role
 * query argument is replaced in it by a closure over the run's managed read. Returns `NOT_READ`
 * when the call itself is not a bound read.
 */
function bindQueryReads(
  reads: ClientManagedQueryReads,
  index: ReadonlyMap<string, ApplicationNativeReadBinding>,
  callable: Function,
  args: unknown[],
  readSite: RelaxedSourceOccurrence | null,
  callNode: { readonly kind: string } | null,
  componentRun: () => ClientComponentRunScope | undefined,
): unknown {
  const opened = (
    binding: ApplicationNativeReadBinding,
    queryId: string,
    run: ClientComponentRunScope,
  ) => {
    if (binding.queryId !== queryId)
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "managed query read row names another query",
      );
    let read = run.values.get(binding.signature) as ((...a: unknown[]) => unknown) | undefined;
    if (read === undefined) {
      read = run.within(binding.open) as (...a: unknown[]) => unknown;
      run.values.set(binding.signature, read);
    }
    return read;
  };
  const unclassified = (run: ClientComponentRunScope | undefined) => {
    if (run === undefined || run.values.has(UNCLASSIFIED)) return;
    run.within(reads.registerUnclassified);
    run.values.set(UNCLASSIFIED, true);
  };
  // The child slot of argument 0: `ChainCall.argSlot` is `1 + i`, `Call.argSlot` `2 + i`.
  const firstSlot = callNode?.kind === "ChainCall" ? 1 : 2;
  for (let i = 0; i < args.length; i++) {
    const queryId = reads.queryIdOf(args[i]);
    if (queryId === undefined) continue;
    const run = componentRun();
    if (run === undefined) continue;
    const binding =
      readSite === null ? undefined : index.get(`${readSiteKey(readSite)}.${firstSlot + i}`);
    if (binding === undefined || binding.argument !== i) {
      unclassified(run);
      continue;
    }
    const read = opened(binding, queryId, run);
    args[i] = binding.zeroParameter ? () => read() : (...given: unknown[]) => read(...given);
  }
  const queryId = reads.queryIdOf(callable);
  if (queryId === undefined) return NOT_READ;
  const run = componentRun();

  if (run === undefined) return NOT_READ;
  const binding = readSite === null ? undefined : index.get(readSiteKey(readSite));
  if (binding === undefined || binding.argument !== undefined) {
    unclassified(run);
    return NOT_READ;
  }
  return opened(binding, queryId, run)(...args);
}
const NOT_READ: unique symbol = Symbol("not a bound read");
/**
 * The values a native query binding's declaration made: its constructor's query and its wrapper's.
 * A binding is made exactly when its unit's cells stage a correlator, so one binding holds one
 * public query that every evaluation of its declaration (each component instance and run, a
 * reset or refresh) receives, and a re-landed unit's new binding makes and correlates a new one.
 */
const bindingValues = new WeakMap<
  ApplicationNativeQueryBinding,
  { inner?: { readonly value: unknown }; wrapped?: { readonly value: unknown } }
>();
interface GeneratedFilePage {
  readonly $component: {
    readonly _$karstFileRoute: { readonly slot: SlotId; readonly key: readonly string[] };
  };
  readonly children?: readonly GeneratedFilePage[];
}
interface NativeFilePage {
  readonly path?: unknown;
  readonly children?: readonly NativeFilePage[];
}
/**
 * The admitted manifest's provenance selects slots; Router still derives all authored config.
 * The slot is read from data the relaxed code supplies: a hand-written descriptor passed to
 * `fileRoutes` mounts any registered slot. Accepted under the open client tier; closing it means
 * checking the slot against the prepared record's generated file-route slots.
 */
function mountedFilePages(
  entries: readonly GeneratedFilePage[],
  routes: readonly NativeFilePage[],
  component: ClientStore["fileRouteComponent"],
  inherited: readonly string[] | undefined = [],
): readonly NativeFilePage[] {
  if (
    component === undefined ||
    !Array.isArray(entries) ||
    !Array.isArray(routes) ||
    entries.length !== routes.length
  ) {
    throw new InterpError(
      "KST_INTERPRETER_EVALUATION_INVALID",
      "file route lacks its generated native mount binding",
    );
  }
  return routes.map((route, index) => {
    const entry = entries[index]!;
    const generated = entry.$component?._$karstFileRoute;
    if (generated === undefined)
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "file route lacks its generated native mount binding",
      );
    const params = routeLevelParamNamesV1(inherited, route.path, route.children);
    return {
      ...route,
      component: component(generated.slot, generated.key, params),
      ...(entry.children === undefined
        ? {}
        : { children: mountedFilePages(entry.children, route.children!, component, params) }),
    };
  });
}
/**
 * The options an interpreted `createRouter` call passes on: each route row whose `component` is a
 * module-level component of the instance (`componentEntry`) mounts it by its slot, as a file page
 * mounts (`mountedFilePages`), under an identity of the row's path and its ancestors' paths, so
 * a row added or removed beside it keeps its mount (a pathless row reads as ""; siblings sharing
 * a path add their order among themselves). A route
 * component then renders as its own entry, never as a child of the run that rendered the Router,
 * so editing it updates its entry in place and the table that names it does not re-run. Other
 * values (inline functions, file pages `fileRoutes` already mounted) pass unchanged. Routes and
 * options are copied, never written: the authored rows may be shared.
 */
function mountedTableOptions(
  options: unknown,
  componentEntry: (value: unknown) => string | undefined,
  component: ClientStore["fileRouteComponent"],
): unknown {
  const routes = (options as { routes?: unknown } | null)?.routes;
  if (options === null || typeof options !== "object" || !Array.isArray(routes)) return options;
  let mounted = false;
  const mount = (
    rows: readonly unknown[],
    at: readonly string[],
    inherited: readonly string[] | undefined,
  ): readonly unknown[] => {
    // Siblings sharing a path keep apart by their order among those siblings.
    const seen = new Map<string, number>();
    return rows.map((row) => {
      if (row === null || typeof row !== "object") return row;
      const path = (row as { path?: unknown }).path;
      const key = typeof path === "string" ? path : path === undefined ? "" : JSON.stringify(path);
      const repeat = seen.get(key) ?? 0;
      seen.set(key, repeat + 1);
      const identity = [...at, repeat === 0 ? key : `${key}#${repeat}`];
      const children = (row as { children?: unknown }).children;
      const params = routeLevelParamNamesV1(inherited, path, children);
      const entry = componentEntry((row as { component?: unknown }).component);
      if (entry === undefined && !Array.isArray(children)) return row;
      const copy = Object.defineProperties({}, Object.getOwnPropertyDescriptors(row));
      if (entry !== undefined) {
        if (component === undefined)
          throw new InterpError(
            "KST_INTERPRETER_EVALUATION_INVALID",
            "Router table route lacks its native mount binding",
          );
        mounted = true;
        Object.defineProperty(copy, "component", {
          value: component(entry as SlotId, identity, params),
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
      if (Array.isArray(children))
        Object.defineProperty(copy, "children", {
          value: mount(children, identity, params),
          enumerable: true,
          configurable: true,
          writable: true,
        });
      return copy;
    });
  };
  const next = mount(routes, ["table"], []);
  if (!mounted) return options;
  const copy = Object.defineProperties({}, Object.getOwnPropertyDescriptors(options));
  Object.defineProperty(copy, "routes", {
    value: next,
    enumerable: true,
    configurable: true,
    writable: true,
  });
  return copy;
}
/**
 * The options an interpreted `createRouter` call passes on, given a `links` plugin that, for the
 * Router's lifetime, adds its navigation probe (`addRouterNavigationProbeV1`) and takes Helm's
 * `APPLICATION_NAVIGATE_EVENT`, as the generated native Router's does, then answers the authored
 * plugin's claims, or none. Options that are not an object pass unchanged; they are copied, never
 * written.
 */
function hostedRouterOptions(options: unknown, onCleanup: (fn: () => void) => void): unknown {
  if (options === null || typeof options !== "object") return options;
  const links = (options as { links?: unknown }).links;
  const copy = Object.defineProperties({}, Object.getOwnPropertyDescriptors(options));
  Object.defineProperty(copy, "links", {
    value: (
      router: {
        readonly intent?: unknown;
        readonly base: unknown;
        readonly navigatorFactory: (base: unknown) => (to: string) => void;
      },
      base: unknown,
    ) => {
      onCleanup(addRouterNavigationProbeV1(globalThis, router));
      const navigate = router.navigatorFactory(router.base);
      const listener = (event: Event): void => {
        if (event.defaultPrevented) return;
        const detail = (event as CustomEvent<unknown>).detail;
        const path =
          detail !== null && typeof detail === "object"
            ? (detail as { path?: unknown }).path
            : undefined;
        if (typeof path !== "string" || !path.startsWith("/")) return;
        const url = new URL(path, globalThis.location.href);
        if (url.origin !== globalThis.location.origin) return;
        event.preventDefault();
        navigate(url.pathname + url.search + url.hash);
      };
      globalThis.document.addEventListener(APPLICATION_NAVIGATE_EVENT, listener);
      onCleanup(() =>
        globalThis.document.removeEventListener(APPLICATION_NAVIGATE_EVENT, listener),
      );
      return typeof links === "function"
        ? Reflect.apply(links, undefined, [router, base])
        : undefined;
    },
    enumerable: true,
    configurable: true,
    writable: true,
  });
  return copy;
}
/**
 * The declarations a successor's new query bindings name, which must evaluate against them so
 * their correlators receive a value although the update leaves them unchanged: a module-level
 * declaration re-evaluates, a component declaring one re-runs its live instances in place.
 */
function rebindingDeclarationsOf(
  previous: Contributions,
  next: Contributions,
  previousReads: ReadBindings,
  nextReads: ReadBindings,
  view: PreparedApplicationClient["view"],
) {
  const running = new Set(queriesOf(previous));
  const reevaluate: InterpreterDeclarationRef[] = [];
  const rerun: InterpreterDeclarationRef[] = [];
  for (const binding of queriesOf(next)) {
    if (running.has(binding)) continue;
    const body = view.modules.find((module) => module.path === binding.modulePath)?.body ?? [];
    const statement = body.find((node) => node.id === binding.declarationNodeId);
    if (statement !== undefined) {
      for (const localName of declarationLocalNames(statement))
        reevaluate.push({ modulePath: binding.modulePath, localName });
      continue;
    }
    const component = body.find(
      (node) =>
        ComponentDecl.is(node) &&
        Block.statements(ComponentDecl.body(node)).some(
          (row) => row.id === binding.declarationNodeId,
        ),
    );
    if (component === undefined || !ComponentDecl.is(component)) {
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "native query binding names no declaration of its module",
      );
    }
    rerun.push({ modulePath: binding.modulePath, localName: ComponentDecl.name(component) });
  }
  // A component whose read rows changed re-runs, though its code did not: its runs then open the
  // successor's reads, and a removed row's read closes with its run.
  const before = new Set(readListOf(previousReads).map((binding) => binding.signature));
  const after = new Set(readListOf(nextReads).map((binding) => binding.signature));
  const changed = [
    ...readListOf(previousReads).filter((binding) => !after.has(binding.signature)),
    ...readListOf(nextReads).filter((binding) => !before.has(binding.signature)),
  ];
  const rerunKeys = new Set(rerun.map((row) => `${row.modulePath}#${row.localName}`));
  for (const binding of changed) {
    if (rerunKeys.has(binding.ownerSlot)) continue;
    const body = view.modules.find((module) => module.path === binding.modulePath)?.body ?? [];
    if (
      !body.some((node) => ComponentDecl.is(node) && ComponentDecl.name(node) === binding.component)
    )
      continue;
    rerunKeys.add(binding.ownerSlot);
    rerun.push({ modulePath: binding.modulePath, localName: binding.component });
  }
  return { reevaluate, rerun };
}
/** The first contributor that names a slot answers it; insertion order keeps the answer stable. */
function crossHostOf(contributions: Contributions): ((slot: string) => unknown) | undefined {
  const resolvers = [...contributions.values()].flatMap((row) =>
    row.resolveCrossHost === undefined ? [] : [row.resolveCrossHost],
  );
  if (resolvers.length === 0) return undefined;
  return (slot) => {
    for (const resolve of resolvers) {
      const cell = resolve(slot);
      if (cell !== undefined) return cell;
    }
    return undefined;
  };
}
interface StoreGraph {
  /** Undefined until the first record installs. */
  prepared: PreparedApplicationClient | undefined;
  /** The project release `prepared` belongs to (page observation's basis); undefined: not supplied. */
  release: ObservationReleaseV1 | undefined;
  /** A replacing install is staged and not committed: the fresh instance's output is provisional. */
  freshPending: boolean;
  contributions: Contributions;
  /** The running units' bound read rows, and the same bindings by read key. */
  reads: ReadBindings;
  readIndex: ReadonlyMap<string, ApplicationNativeReadBinding>;
  externals: (slot: string) => unknown;
  resolveCrossHost: ((slot: string) => unknown) | undefined;
  /** The running units' transport cells, by path and transport rows (`transportCellsKey`). */
  unitCells: ReadonlyMap<string, ApplicationClientContribution>;
  /** The running record's interpreted slots. */
  slots: ReadonlySet<SlotId>;
  /** Installed host library namespaces, by `installedLibraryId`. */
  libraries: ReadonlyMap<string, InterpretedLibraryNamespace>;
  /**
   * While an update begins (a preview's or a release's): the namespaces its target binds, which
   * the Router action journal reads besides `libraries`.
   */
  updateLibraries: ReadonlyMap<string, InterpretedLibraryNamespace> | undefined;
  live: ClientInterpreterInstance | undefined;
  /** The Router action journal of `live`, or of the load that failed to make it. */
  journal: RouterActionJournal | undefined;
  /**
   * While a fresh instance replaces `from`'s: `from`'s urls go back to their earlier holders just
   * before the fresh load (`reinstate` undoes that), or at the commit if nothing loaded.
   */
  handover: { readonly from: RouterActionJournal; reinstate?: () => void } | undefined;
  readonly usage: ClientUsage[];
  readonly usageTotals: Map<ClientUsage["phase"], ClientUsage>;
  readonly handle: ApplicationClientInstance;
  disposed: boolean;
  ownedDisposers: Array<() => void>;
  /** The running instance's views, by placement key. */
  placed: Map<string | object, PlacedView>;
  failure: unknown;
  /**
   * The one open preview; nothing commits it. A newer preview or a release ends it displaced
   * (`displacePreview`), every other end aborts it.
   */
  preview?: OpenPreview;
  /** The saved record re-runs for a release that did not take its re-runs: it reports nothing. */
  restoring: boolean;
}
/**
 * One rendered interpreted entry view and the placement that claims it. The view lives in
 * a store-owned root of its own, not in the slot body run: an ESM parent's re-run replaces the slot
 * node that placed it, and the successor node at the same placement adopts the view (its state and
 * DOM) instead of rendering a fresh one. Props reach it through a stable view over the current
 * claimant's props.
 */
interface PlacedView {
  readonly entryId: string;
  /** Its key in the instance's views (`ClientInterpreterInstance.render`). */
  readonly instanceKey: object;
  /** The context record of the current placing owner; its root holds a copy (`retargetContexts`). */
  context: object | undefined;
  /** Its root owner, and the boundary that root's record forwards to the placing owner's. */
  readonly root: ContextOwner | null;
  readonly boundary: ClaimantBoundary | undefined;
  readonly value: unknown;
  readonly setProps: (props: unknown) => void;
  readonly dispose: () => void;
  claimant: ClientPlacement;
  /** The claimant left its placing body; the view waits for a successor claim or disposal. */
  released: boolean;
  /** Cancels the hold of a released view. */
  hold: (() => void) | undefined;
  /** Its key was claimed twice by one run: no later run resumes it. */
  repeated: boolean;
}

const stores = new WeakMap<object, StoreGraph>();

/** An owner's context record (`@karst/solid-kernel` `Owner._context`). */
interface ContextOwner {
  _context: Record<PropertyKey, unknown>;
}

/** Whether two context records name the same contexts; their values may differ. */
function sameContexts(a: object | undefined, b: object | undefined): boolean {
  if (a === b) return true;
  const keys = a === undefined ? [] : Reflect.ownKeys(a);
  const other = b === undefined ? [] : Reflect.ownKeys(b);
  return keys.length === other.length && keys.every((key) => other.includes(key));
}

const EMPTY_CELLS: ReadonlyMap<string, ApplicationClientContribution> = new Map();
const NO_SLOTS: ReadonlySet<SlotId> = new Set();
const NO_LIBRARIES: ReadonlyMap<string, InterpretedLibraryNamespace> = new Map();
const unresolvedExternal = (): never => {
  throw new InterpError("KST_INTERPRETER_EVALUATION_INVALID", "external target is not installed");
};

/** Bounded deterministic resource observations for this exact native installation. */
export function clientUsageSnapshot(store: ClientStore): readonly ClientUsage[] {
  return Object.freeze([...(stores.get(store.identity ?? store)?.usageTotals.values() ?? [])]);
}

/**
 * Who opened the store's one preview: the agent preview controller (`agent`, an issuer's
 * candidate, `previewInterpretedCandidate`) or the editing page itself (`local`, a literal
 * candidate, `previewLocalCandidateV1`).
 */
export type PreviewOwner = "agent" | "local";

/**
 * Why a preview ended, as its owner's listener hears it: a newer preview of the same owner
 * replaced it, an agent preview arrived over a local candidate, a release moved the graph, the
 * page replaced its public environment under the saved record, its owner ended it, or the store
 * was disposed.
 */
export type PreviewAbortReason =
  | "replaced"
  | "agent-preview"
  | "release"
  | "environment"
  | "ended"
  | "disposed";

interface OpenPreview {
  readonly owner: PreviewOwner;
  readonly epoch: string;
  readonly transaction: ClientInterpreterPreparedUpdate;
  readonly onAbort: ((reason: PreviewAbortReason) => void) | undefined;
  readonly onEnd: PreviewCandidate["onEnd"];
  /** The entry slots the preview defined (`ClientStore.previewSlots`); undefined: none. */
  readonly definedSlots: ReadonlySet<SlotId> | undefined;
  /** Withdraws `definedSlots`, but those a release reserved or a successor preview took; undefined: none. */
  readonly withdrawSlots: (() => void) | undefined;
  /** Restores the saved record's contributions and reads, and aborts the preview's transport. */
  readonly unbind: () => void;
  /**
   * Parks the query entries the preview's runs read (`parkReadsOf`) as the preview ends; the
   * result finishes. An agent preview's finish reads again an entry a successor took whose read is
   * in flight or failed: the preview's server refuses reads once a save commits or the preview
   * ends. A delivered value stays: a query whose source reference the preview's table changed is
   * read again by that table's restore (`revalidateChangedNativeQuerySources`), and the host fences
   * a binding whose table a preview's view presents.
   */
  readonly parkReads: () => () => void;
  /** The store's attachment registrations when the saved record has hooks: told when it ends. */
  readonly attachments: InterpretedAttachmentRegistryV1 | undefined;
  /** The candidate's prepared record: the preview overlay runs an instance of its own over it. */
  readonly prepared: PreparedApplicationClient;
  /**
   * Ends the preview overlay's instance (`agentPreviewCandidate`): the preview's end runs it
   * first, so no instance over the candidate outlives the preview. Undefined: none is open.
   */
  overlay: (() => void) | undefined;
}

/**
 * Park the query entries that the runs now registered under the read owners of `lists` hold: a
 * run that ends empties its entry without closing it, so a successor run reading the same key
 * attaches to it instead of opening a new one. The result closes the entries no run took.
 */
function parkReadsOf(
  store: ClientStore,
  lists: readonly ReadBindings[],
  options?: { readonly readAgain?: "unsettled" },
): () => void {
  const owners = new Set(lists.flatMap((reads) => readListOf(reads).map((row) => row.ownerSlot)));
  if (owners.size === 0 || store.managedQueryReads === undefined) return () => undefined;
  return store.managedQueryReads.beginReplacement([...owners], options);
}

/**
 * Abort the open preview, whoever owns it, and tell its owner why from a microtask, when the page
 * shows the saved record. Aborts run inside a release's apply, a newer install and dispose; a
 * listener called there could install a preview the caller then applies over (KST_PROGRAM_CLIENT_RENDER_REFUSED), so it
 * runs after the caller finishes, and its error cannot fail the caller. The candidate's `onEnd`
 * runs in this task, before the transaction aborts; the entry slots the preview defined are
 * withdrawn once it aborted, but those a release has reserved (`ClientStore.previewSlots`).
 */
function abortPreview(graph: StoreGraph, reason: PreviewAbortReason): () => void {
  const open = graph.preview;
  if (open === undefined) return () => undefined;
  // The saved runs the revert brings back take the entries the preview's runs held; a successor
  // that ends the preview (a newer one, a release) finishes the parking once its runs read.
  const finishParking = open.parkReads();
  try {
    endPreview(graph, open, reason);
  } catch (error) {
    finishParking();
    throw error;
  }
  return finishParking;
}

/**
 * End `open` displaced (`endPreview`'s `displaced`) for a successor that begins in this task: the
 * saved record does not re-run first, and the successor's update makes the re-runs the preview
 * owes. That re-run built state the update disposed at once: a memo still in flight that a library
 * instance the update kept waited on, which held the update's error from its boundary for good.
 * `rerunSaved`, called once the successor's update was attempted, makes the owed re-runs when no
 * update took them; calling it again does nothing. `finishParking` ends the parking of the entries
 * the preview's runs read. Undefined, and nothing ended, when the preview defined an entry slot
 * `keeps` does not keep: its withdraw needs a Router to leave its page first (`abortPreview`).
 *
 * `handOver`: the successor is a preview that adds every slot the open one defined again, so they
 * stay defined for it, a Router's view on one staying live. `withdrawKept`, called after
 * `rerunSaved`, withdraws those it did not take.
 */
function displacePreview(
  graph: StoreGraph,
  open: OpenPreview,
  reason: PreviewAbortReason,
  keeps: (slot: SlotId) => boolean,
  handOver = false,
):
  | {
      readonly rerunSaved: () => void;
      readonly finishParking: () => void;
      readonly withdrawKept: () => void;
    }
  | undefined {
  if (open.definedSlots !== undefined && ![...open.definedSlots].every(keeps)) return undefined;
  const finishParking = open.parkReads();
  try {
    return {
      rerunSaved: endPreview(graph, open, reason, true, !handOver),
      finishParking,
      withdrawKept: () => open.withdrawSlots?.(),
    };
  } catch (error) {
    try {
      // The failed end re-ran the saved record: no successor takes the slots it kept.
      if (handOver) open.withdrawSlots?.();
    } finally {
      finishParking();
    }
    throw error;
  }
}

/**
 * End the open preview for a release's apply, which keeps the slots `keeps` names. The second
 * result, called once the release's update was attempted (or at once when it makes none), re-runs
 * the saved record when no update took its re-runs and ends the attachment hold; the re-run
 * reports no failure, which would name the release. Calling it again does nothing.
 */
function endPreviewForRelease(
  graph: StoreGraph,
  keeps: (slot: SlotId) => boolean,
): [finishParking: () => void, rerunSaved: () => void] {
  const open = graph.preview;
  if (open === undefined) return [() => undefined, () => undefined];
  const ended = displacePreview(graph, open, "release", keeps);
  if (ended === undefined) return [abortPreview(graph, "release"), () => undefined];
  return [
    ended.finishParking,
    () => {
      graph.restoring = true;
      try {
        ended.rerunSaved();
      } finally {
        graph.restoring = false;
        // The hold ends: attached programs settle on the successor's hosts, in its reveal.
        open.attachments?.preview(false);
      }
    },
  ];
}

/**
 * `displaced`: another preview installs next in this task. The saved record does not re-run and
 * the attachment hold stays, for the caller to end. The result, called once that install was
 * attempted, re-runs the saved record when no update took its re-runs
 * (`ClientInterpreterPreparedUpdate.displace`). `withdraw` false: the defined slots stay for that
 * preview (`displacePreview`'s `handOver`).
 */
function endPreview(
  graph: StoreGraph,
  open: OpenPreview,
  reason: PreviewAbortReason,
  displaced = false,
  withdraw = true,
): () => void {
  graph.preview = undefined;
  if (open.overlay !== undefined) {
    const overlay = open.overlay;
    open.overlay = undefined;
    try {
      overlay();
    } catch {
      // The overlay's instance is no part of the page: its end never changes the preview's.
    }
  }
  // A release's apply restores the saved record only for its update to begin from it. A component
  // of that record that fails again was reported when it ran; reported now, the failure would
  // name the release being applied, whose code did not run.
  graph.restoring = reason === "release";
  let rerunSaved: () => void = () => undefined;
  try {
    try {
      open.onEnd?.(reason);
    } finally {
      try {
        // The saved record re-runs over its own cells and reads (a displaced preview: the runs
        // that take its place read them).
        try {
          open.unbind();
        } finally {
          if (displaced) rerunSaved = open.transaction.displace();
          else open.transaction.abort();
        }
      } finally {
        try {
          if (withdraw) open.withdrawSlots?.();
        } finally {
          // The hold ends: attached programs return to the saved record's hosts (or settle on the
          // release's, in its reveal).
          if (!displaced) open.attachments?.preview(false);
        }
      }
    }
  } catch (error) {
    // A displaced end that failed: no install follows, so it ends as any other end does.
    try {
      rerunSaved();
    } finally {
      if (displaced) open.attachments?.preview(false);
    }
    throw error;
  } finally {
    graph.restoring = false;
    const listener = open.onAbort;
    if (listener !== undefined) queueMicrotask(() => listener(reason));
  }
  return rerunSaved;
}

/**
 * Revert the store's agent preview (of `epoch`, when given). A local candidate stays: the agent
 * preview controller's refresh on feed open or reconnect does not end it.
 */
export function revertClientPreview(store: ClientStore, epoch?: string): void {
  const graph = stores.get(store.identity ?? store);
  const open = graph?.preview;
  if (open?.owner !== "agent" || (epoch !== undefined && open.epoch !== epoch)) return;
  abortPreview(graph!, "ended")();
}

/**
 * A reveal starts while an agent preview is open: the reveal ends its transport, and the release's
 * graph step ends the preview. The returned check, run once the reveal's synchronous commit
 * returned, reverts that same preview when it is still open: the reveal failed before its graph
 * step, or had none (a release naming the saved record).
 */
export function previewOutlivingReveal(store: ClientStore): () => void {
  const graph = stores.get(store.identity ?? store);
  const open = graph?.preview;
  if (graph === undefined || open?.owner !== "agent") return () => undefined;
  return () => {
    if (graph.preview === open) abortPreview(graph, "ended")();
  };
}

/**
 * The page replaced its public environment object (`import.meta.env`) under the release it runs:
 * refresh the store's live instance at the running record. An open preview, whoever owns it, ends
 * first (`environment`), as for a release: the refresh begins from the saved record. The live
 * instance then takes the realm's new object as its `import.meta.env` row; the declarations that
 * read it re-evaluate and the components that read it re-run in place, with an update's state
 * matching, so a signal beside the read keeps its value.
 *
 * The refresh is provisional, as a prepared update is: `commit` keeps it, `abort` restores the
 * runs and the row the instance ran with. A result that is not `ok` already reverted. Undefined
 * when the store runs no instance: nothing holds the old object.
 */
export function beginClientEnvironmentRefresh(
  store: ClientStore,
): ClientInterpreterUpdateTransaction | undefined {
  const graph = stores.get(store.identity ?? store);
  if (graph === undefined || graph.disposed) return undefined;
  const finishPreview = abortPreview(graph, "environment");
  const live = graph.live;
  if (live === undefined || graph.prepared === undefined) {
    finishPreview();
    return undefined;
  }
  // A component re-run closes its reads before its successor run opens them again: their query
  // entries stay parked, not closed, until the refresh settles.
  const finishOwn = parkReadsOf(store, [graph.reads]);
  const finish = (): void => {
    try {
      finishOwn();
    } finally {
      finishPreview();
    }
  };
  let attempt: ClientInterpreterUpdateTransaction;
  try {
    attempt = live.beginRefresh({ rerun: [], environment: true });
  } catch (error) {
    finish();
    throw error;
  }
  let settled = false;
  const settle = (operation: "commit" | "abort"): void => {
    if (settled) return;
    settled = true;
    try {
      attempt[operation]();
    } finally {
      finish();
    }
  };
  return Object.freeze({
    result: attempt.result,
    commit: () => settle("commit"),
    abort: () => settle("abort"),
  });
}

/** The store's graph while it runs a saved record; undefined before the first install and once disposed. */
function runningGraphOf(store: ClientStore): StoreGraph | undefined {
  const graph = stores.get(store.identity ?? store);
  return graph === undefined ||
    graph.disposed ||
    graph.live === undefined ||
    graph.prepared === undefined
    ? undefined
    : graph;
}

/**
 * One agent preview's transport binding: the loader-owned binders a release's slot registrations
 * receive (`InterpretedSlotPorts`), opened for the module-scope slots of the candidate units whose
 * transport rows the running record lacks. `commit` makes the bindings current before the
 * candidate runs; `abort` releases exactly what it bound and is idempotent.
 */
export interface PreviewTransport {
  readonly portsFor: (slot: SlotId) => InterpretedSlotPorts;
  commit(): void;
  abort(): void;
}

/** A candidate record over the running saved one, and its record-keyed evidence. */
interface PreviewCandidate {
  readonly epoch: string;
  readonly recordId: NfRecordId;
  readonly record: NfRecordV1;
  /** Every unit of `record`, decoded, by path. */
  readonly units: ReadonlyMap<string, DecodedNfUnitV1>;
  /** `step: "candidate"`; null: coded resets. */
  readonly correspondence: InterpreterRecordCorrespondenceV1 | null;
  /** Additional namespaces authenticated against the exact installed client image. */
  readonly libraries?: ReadonlyMap<string, InterpretedLibraryNamespace>;
  /**
   * Install the page values the preview carries: runs once the displaced preview ended, just before
   * the candidate's update begins, and never for a candidate refused before it.
   */
  readonly onBegin?: () => void;
  /**
   * Runs synchronously when a begun preview ends (`ended` for an update that failed to begin),
   * before its transaction aborts, so the saved record re-runs under what it restores.
   */
  readonly onEnd?: (reason: PreviewAbortReason) => void;
  /**
   * Open the transport of the candidate's units that build cells and of the saved query units it
   * drops (`previewUnitBindingsOf`), once `onBegin` ran. Absent: a candidate with such a unit
   * refuses (KST_INTERPRETER_EVALUATION_INVALID).
   */
  readonly bindTransport?: (slots: ReadonlySet<SlotId>) => PreviewTransport;
}

/**
 * Install `candidate` as `owner`'s preview over the saved record of a running graph, first
 * ending the open preview with `displaced`. Returns the KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE refusal, with nothing applied
 * and no preview open, for a candidate the instance cannot run in place. A failed update throws
 * its coded error (`applicationUpdateFailure`) and leaves no preview open.
 *
 * The open preview ends without re-running the saved record: the candidate's update re-runs what
 * the displaced preview had re-run among its own, so each component runs once, under the
 * candidate, with state matched from the saved record. A candidate refused before its update runs
 * anything re-runs the saved record instead, so the saved page shows. The entry slots the open
 * preview defined that the candidate adds too pass to the candidate defined, so a Router showing
 * one of their pages stays on it: a saved body run in between would call saved server functions
 * the server's applied preview may lack. An open preview that defined an entry slot the candidate
 * does not add ends as any other, re-running the saved record: a Router showing one of its pages
 * leaves it in that re-run, before the slot is withdrawn.
 */
function installPreview(
  store: ClientStore,
  graph: StoreGraph,
  candidate: PreviewCandidate,
  owner: PreviewOwner,
  onAbort: OpenPreview["onAbort"],
  displaced: PreviewAbortReason,
): ClientInterpreterUpdateDiagnostic | undefined {
  const open = graph.preview;
  if (open === undefined) return installCandidate(store, graph, candidate, owner, onAbort);
  // Any arriving preview ends the open one first, so a candidate that fails its checks below
  // leaves the saved page showing rather than the displaced preview. Its entries stay parked
  // until the candidate's runs read.
  const adds = new Set<SlotId>();
  for (const { entryId } of candidate.record.entries)
    if (!graph.slots.has(entryId as SlotId)) adds.add(entryId as SlotId);
  const ended = displacePreview(graph, open, displaced, (slot) => adds.has(slot), true);
  if (ended === undefined) {
    const finishDisplaced = abortPreview(graph, displaced);
    try {
      return installCandidate(store, graph, candidate, owner, onAbort);
    } finally {
      finishDisplaced();
    }
  }
  const { rerunSaved, finishParking, withdrawKept } = ended;
  try {
    return installCandidate(store, graph, candidate, owner, onAbort, rerunSaved);
  } finally {
    try {
      try {
        try {
          rerunSaved();
        } finally {
          // A candidate refused before it defined its slots: the saved record re-ran, so a
          // Router left the kept pages before they are withdrawn.
          withdrawKept();
        }
      } finally {
        // The displaced preview's hold ends with it unless the candidate's preview holds now.
        if (graph.preview === undefined) open.attachments?.preview(false);
      }
    } finally {
      finishParking();
    }
  }
}

/** `rerunSaved`: `endPreview`'s result for the preview this install displaced. */
function installCandidate(
  store: ClientStore,
  graph: StoreGraph,
  candidate: PreviewCandidate,
  owner: PreviewOwner,
  onAbort: OpenPreview["onAbort"],
  rerunSaved: () => void = () => undefined,
): ClientInterpreterUpdateDiagnostic | undefined {
  const saved = graph.prepared!;
  const libraries = candidate.libraries ?? graph.libraries;
  const values: Record<string, unknown> = {};
  for (const binding of candidate.record.hostBindings) {
    const namespace = libraries.get(binding.installedLibraryId);
    if (
      namespace === undefined ||
      (binding.exportName !== "*" && !Object.hasOwn(namespace, binding.exportName))
    ) {
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "preview changed a saved native host binding",
      );
    }
    values[binding.slot] = binding.exportName === "*" ? namespace : namespace[binding.exportName];
  }
  const prepared = prepareInterpreterInstanceFromUnits({
    recordId: candidate.recordId,
    record: candidate.record,
    units: candidate.units,
    library: saved.library,
    values,
    libraries,
    previous: saved,
  });
  const live = graph.live!;
  // The candidate's added entry slots are defined below, before its update runs: a Router's page
  // of an entry it drops (a renamed page component) gives way to the candidate's in place.
  const refusal = live.updateRefusal({
    execution: prepared.execution,
    view: prepared.view,
    addedEntriesDefined: true,
  });
  if (refusal?.code === "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE") return refusal;
  const stateCorrespondence = correspondenceOf(saved, prepared, candidate.correspondence);
  // No attached program runs on unaccepted source: the preview holds attachment activation, so the
  // hosts the candidate re-runs orphan their environments and none opens until the preview ends.
  const attachments =
    saved.record.attachmentHooks === true ? interpretedAttachmentsOf(store) : undefined;
  // The candidate's page values become current once the displaced preview ended, before it runs.
  candidate.onBegin?.();
  let transaction: ClientInterpreterPreparedUpdate;
  let withdrawSlots: OpenPreview["withdrawSlots"];
  let definedSlots: OpenPreview["definedSlots"];
  let transport: PreviewTransport | undefined;
  let candidateReads: ReadBindings = NO_READS;
  const running = {
    contributions: graph.contributions,
    reads: graph.reads,
    index: graph.readIndex,
  };
  let unbound = false;
  const unbind = (): void => {
    if (unbound) return;
    unbound = true;
    graph.contributions = running.contributions;
    graph.reads = running.reads;
    graph.readIndex = running.index;
    transport?.abort();
  };
  // The candidate's page values (its server identity table, record routes, server side) end once,
  // before the saved runs re-run: a saved read under the candidate's table finds no row for a query
  // the candidate moved, and that throw stops the instance. Every revert ends them, a failed
  // attempt's inside `beginUpdate` included; the preview's end (`endPreview`) ends them first.
  let carriedEnded = false;
  const endCarried = (reason: PreviewAbortReason): void => {
    if (carriedEnded) return;
    carriedEnded = true;
    candidate.onEnd?.(reason);
  };
  try {
    // An entry the saved record lacks (an added file page a Router mounts by its slot) is defined
    // as a release's graph stage defines it, before the update runs: a Router that gains a page
    // matching the open URL renders it then.
    const added = new Map<SlotId, unknown>();
    for (const { entryId } of candidate.record.entries)
      if (!graph.slots.has(entryId as SlotId))
        added.set(entryId as SlotId, interpretedEntryBody(graph.handle, entryId));
    if (added.size > 0) {
      if (store.previewSlots === undefined)
        throw new InterpError(
          "KST_INTERPRETER_EVALUATION_INVALID",
          "client cannot define a preview's added entry slots",
        );
      withdrawSlots = store.previewSlots(added);
      definedSlots = new Set(added.keys());
      workCount("client-executor.preview.entry-slots", added.size);
    }
    // The candidate's transport cells, as a release stages them: a unit whose transport rows the
    // running record has keeps its cells, any other builds its own through the preview's binders,
    // committed before the candidate runs; the graph's contributions and reads are the candidate's
    // until the preview ends. The saved graph's `unitCells` stay: a release builds its own.
    const bound = previewUnitBindingsOf(
      prepared,
      saved,
      graph.unitCells,
      graph.reads,
      store.managedQueryReads,
      (slots) => {
        if (candidate.bindTransport === undefined)
          throw new InterpError(
            "KST_INTERPRETER_EVALUATION_INVALID",
            "client cannot bind a preview's transport cells",
          );
        transport = candidate.bindTransport(slots);
        return transport;
      },
    );
    transport?.commit();
    const contributions: Contributions = new Map(
      [...bound.unitCells].map(([key, cells]) => [`unit:${key}`, cells]),
    );
    const { reevaluate, rerun } = rebindingDeclarationsOf(
      graph.contributions,
      contributions,
      graph.reads,
      bound.reads,
      prepared.view,
    );
    graph.contributions = contributions;
    graph.reads = bound.reads;
    graph.readIndex = readIndexOf(bound.reads);
    const resolveCrossHost = crossHostOf(contributions);
    // The saved runs the update ends leave their entries parked for the candidate's runs.
    const finishParking = parkReadsOf(store, [running.reads, bound.reads]);
    graph.updateLibraries = libraries;
    attachments?.preview(true);
    try {
      transaction = live.beginUpdate({
        preview: true,
        execution: prepared.execution,
        view: prepared.view,
        addedEntriesDefined: true,
        revisionId: prepared.execution.executionId,
        ...(reevaluate.length === 0 ? {} : { reevaluate }),
        ...(rerun.length === 0 ? {} : { rerun }),
        ...(prepared.sourceOrigins === undefined ? {} : { sourceOrigins: prepared.sourceOrigins }),
        ...(stateCorrespondence === undefined ? {} : { stateCorrespondence }),
        // An unsaved candidate: its output stays provisional (a preview never commits; a release replaces it).
        observation: { units: prepared.units, source: PROVISIONAL_OBSERVATION_SOURCE },
        resolveEnvironment: () => {
          throw new InterpError(
            "KST_INTERPRETER_EVALUATION_INVALID",
            "unqualified preview environment slot",
          );
        },
        ...(resolveCrossHost === undefined ? {} : { resolveCrossHost }),
        // A failing attempt reverts inside this call: the saved runs re-run over the saved page
        // values, reads, cells and query bindings.
        onRevert: () => {
          try {
            endCarried("ended");
          } finally {
            unbind();
          }
        },
      });
    } finally {
      graph.updateLibraries = undefined;
      finishParking();
    }
    candidateReads = bound.reads;
  } catch (error) {
    try {
      endCarried("ended");
    } finally {
      try {
        try {
          unbind();
        } finally {
          // No update took the displaced preview's re-runs: the saved record re-runs now.
          rerunSaved();
        }
      } finally {
        withdrawSlots?.();
        attachments?.preview(false);
      }
    }
    throw error;
  }
  if (!transaction.result.ok) {
    try {
      endCarried("ended");
    } finally {
      try {
        try {
          unbind();
        } finally {
          try {
            transaction.abort();
          } finally {
            // An update refused before it ran anything took no re-runs.
            rerunSaved();
          }
        }
      } finally {
        withdrawSlots?.();
        attachments?.preview(false);
      }
    }
    // The update cannot run in place after all (a Router kept the page of an entry the candidate
    // drops, or the update guard stopped a re-run): no preview, as a refusal. Its save mounts it.
    const [diagnostic] = transaction.result.diagnostics;
    if (diagnostic?.code === "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE") return diagnostic;
    throw applicationUpdateFailure(transaction.result, store.hostDiagnostic);
  }
  graph.preview = {
    owner,
    epoch: candidate.epoch,
    transaction,
    onAbort,
    onEnd: endCarried,
    definedSlots,
    withdrawSlots,
    unbind,
    parkReads: () =>
      parkReadsOf(
        store,
        [running.reads, candidateReads],
        owner === "agent" ? { readAgain: "unsettled" } : undefined,
      ),
    attachments,
    prepared,
    overlay: undefined,
  };
  return undefined;
}

/**
 * The store's open agent preview as the preview overlay takes it (`image/preview-overlay.ts`):
 * the candidate's prepared record, which the overlay runs in an interpreter instance of its own,
 * and `own`, which gives the preview that instance's end. The preview's end runs it before
 * anything else, and `own` ends the instance an earlier call gave, so at most one runs and none
 * outlives its preview; `disown(end)` forgets an end that already ran. Undefined when no agent
 * preview is open. The page's instance takes no part in the overlay's.
 */
export function agentPreviewCandidate(store: ClientStore):
  | {
      readonly prepared: PreparedApplicationClient;
      readonly own: (end: () => void) => void;
      readonly disown: (end: () => void) => void;
    }
  | undefined {
  const open = stores.get(store.identity ?? store)?.preview;
  if (open?.owner !== "agent") return undefined;
  return {
    prepared: open.prepared,
    own(end) {
      const earlier = open.overlay;
      open.overlay = end;
      earlier?.();
    },
    disown(end) {
      if (open.overlay === end) open.overlay = undefined;
    },
  };
}

/**
 * One unsaved agent preview: the candidate NF record and
 * its units update the running instance in place as a provisional transaction, which
 * `revertClientPreview` and any later release abort. It replaces the open preview; a
 * local candidate's owner hears `agent-preview`. The candidate binds the saved
 * record's installed libraries. A unit whose transport rows the saved record has keeps its
 * cross-host cells; any other builds its own through `bindTransport`, as a release does, and the
 * preview's end releases them: the issuer sends the preview while the host runs the candidate's
 * own server. New native imports resolve only through namespaces authenticated against the
 * exactly installed client image; unknown libraries refuse.
 * Returns false, with nothing applied, for a candidate the instance cannot run in place
 * (KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE): its save mounts it fresh, so it has no preview.
 */
export function previewInterpretedCandidate(
  input: PreviewCandidate & { readonly store: ClientStore },
): boolean {
  const graph = runningGraphOf(input.store);
  if (graph === undefined || input.epoch.length === 0) {
    throw new InterpError(
      "KST_INTERPRETER_EVALUATION_INVALID",
      "preview does not name a running saved record",
    );
  }
  const displaced = graph.preview?.owner === "local" ? "agent-preview" : "replaced";
  return installPreview(input.store, graph, input, "agent", undefined, displaced) === undefined;
}

/** A local candidate install (`previewLocalCandidateV1`). */
export interface LocalCandidateInputV1 {
  /** Names the candidate; non-empty. */
  readonly epoch: string;
  /** The module path of the slot's unit: the element address's path. */
  readonly modulePath: string;
  /** The slot the element facts offered, with the served unit's ids. */
  readonly slot: LocalLiteralSlotV1;
  /** The value the save will write. */
  readonly value: LocalLiteralValueV1;
  /** Heard once when this candidate ends, with why; a refused install opens nothing to end. */
  readonly onAbort?: (reason: PreviewAbortReason) => void;
}

/**
 * - `installed`: the candidate renders; `moduleId` is the candidate unit's, which reconciliation
 *   compares with the saved release's (`runningUnitV1`).
 * - `refused`: nothing installed. `not-running`: the store runs no saved record; `agent-preview`:
 *   an agent preview is open, and stays; `stale-unit`: the running record's unit at
 *   `modulePath` is not `slot.unitId`; `builder`: `localLiteralCandidateV1` refused the value.
 * - `unsupported`: the running instance cannot take the candidate in place (KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE).
 */
export type LocalCandidateResultV1 =
  | { readonly kind: "installed"; readonly moduleId: string }
  | {
      readonly kind: "refused";
      readonly reason: "not-running" | "agent-preview" | "stale-unit" | "builder";
      readonly detail: string;
    }
  | { readonly kind: "unsupported"; readonly diagnostic: ClientInterpreterUpdateDiagnostic };

/** Domains of a local candidate's unit and record ids: never an issued id (`nfUnitIdOf`). */
const LOCAL_UNIT_ID_DOMAIN = "local-nf-unit/2";
const LOCAL_RECORD_ID_DOMAIN = "local-nf-record/3";
const localIdEncoder = new TextEncoder();
/** A `b3:` id of `parts` under `domain`, NUL-separated as the issued ids separate their domain. */
const localIdOf = (domain: string, ...parts: readonly string[]): string =>
  hashCanonicalId("b3:", localIdEncoder.encode([domain, ...parts].join("\0")));

/**
 * The editing page's local preview of one literal (visual editor local previews, plan §9.4):
 * build the candidate unit of `value` in `slot` from the running saved unit at `modulePath`
 * (`localLiteralCandidateV1`) and install it as the store's `local` preview, as an agent preview
 * installs.
 *
 * The candidate record is the saved record with the changed path's unit id replaced; it keeps
 * `siteRosterId`, and every other unit is the saved record's received unit, by object, so its
 * preparation is reused. Its unit and record ids are local: admission never recomputes ids, and
 * the candidate's are hashed under their own domains from the saved ids and the candidate's
 * module id, so they never equal an issued id. Its evidence is self-issued, the only such: no
 * site is added, removed or reordered, so every non-declaration site pairs with itself and state
 * is kept as across the saved release. The candidate's transaction never commits; a release, a
 * newer candidate, an agent preview, `endLocalCandidateV1` or disposal aborts it and
 * tells `onAbort`.
 *
 * Unless an agent preview is open, the open local candidate ends (`replaced`) whatever the
 * outcome, so a refused, unsupported or thrown install shows the saved page. A failed update
 * throws its coded error, as an agent preview's does.
 */
export function previewLocalCandidateV1(
  store: ClientStore,
  input: LocalCandidateInputV1,
): LocalCandidateResultV1 {
  const refused = (
    reason: Extract<LocalCandidateResultV1, { kind: "refused" }>["reason"],
    detail: string,
  ): LocalCandidateResultV1 => Object.freeze({ kind: "refused", reason, detail });
  if (input.epoch.length === 0)
    throw new InterpError(
      "KST_INTERPRETER_EVALUATION_INVALID",
      "local preview candidate has no epoch",
    );
  const graph = runningGraphOf(store);
  if (graph === undefined) return refused("not-running", "the store runs no saved record");
  if (graph.preview?.owner === "agent") return refused("agent-preview", "an agent preview is open");
  abortPreview(graph, "replaced")();
  const saved = graph.prepared!;
  const row = saved.record.units.find((unit) => unit.path === input.modulePath);
  if (row?.unitId !== input.slot.unitId)
    return refused(
      "stale-unit",
      `running unit of ${input.modulePath} is ${row?.unitId ?? "absent"}, not ${input.slot.unitId}`,
    );
  const built = localLiteralCandidateV1(
    receivedInterpretedUnitOf(saved, row.path)!,
    input.slot,
    input.value,
  );
  if (!built.ok) return refused("builder", built.reason);
  const moduleId = built.unit.unit.moduleId;
  const unitId = localIdOf(LOCAL_UNIT_ID_DOMAIN, row.unitId, moduleId) as NfUnitId;
  const record: NfRecordV1 = Object.freeze({
    ...saved.record,
    units: Object.freeze(
      saved.record.units.map((unit) => (unit === row ? Object.freeze({ ...row, unitId }) : unit)),
    ),
  });
  const recordId = localIdOf(
    LOCAL_RECORD_ID_DOMAIN,
    saved.recordId,
    row.path,
    unitId,
  ) as NfRecordId;
  const units = new Map<string, DecodedNfUnitV1>();
  const sitePairs: AuthoredSiteOperationPairV1[] = [];
  for (const { path } of record.units) {
    const unit = path === row.path ? built.unit : receivedInterpretedUnitOf(saved, path)!;
    units.set(path, unit);
    for (const site of unit.unit.sites)
      if (site.kind !== "declaration") sitePairs.push({ previous: site.ref, next: site.ref });
  }
  const refusal = installPreview(
    store,
    graph,
    {
      epoch: input.epoch,
      recordId,
      record,
      units,
      correspondence: {
        previous: saved.recordId,
        next: recordId,
        step: "candidate",
        breaks: [],
        sitePairs,
      },
    },
    "local",
    input.onAbort,
    "replaced",
  );
  return refusal === undefined
    ? Object.freeze({ kind: "installed", moduleId })
    : Object.freeze({ kind: "unsupported", diagnostic: refusal });
}

/** End the store's local candidate, when one is open; its owner hears `ended`. */
export function endLocalCandidateV1(store: ClientStore): void {
  const graph = stores.get(store.identity ?? store);
  if (graph?.preview?.owner === "local") abortPreview(graph, "ended")();
}

/**
 * The saved record's unit at `modulePath`: its issued unit id and module id, which a preview
 * does not change. After a release installs it is the release's: reconciliation compares its
 * `moduleId` with the candidate's. Undefined when the store runs no unit there.
 */
export function runningUnitV1(
  store: ClientStore,
  modulePath: string,
): { readonly unitId: NfUnitId; readonly moduleId: string } | undefined {
  const prepared = runningGraphOf(store)?.prepared;
  const row = prepared?.record.units.find((unit) => unit.path === modulePath);
  if (prepared === undefined || row === undefined) return undefined;
  return Object.freeze({
    unitId: row.unitId,
    moduleId: prepared.units.get(modulePath)!.unit.moduleId,
  });
}

/** The scalar and string-list repair params a client diagnostic carries. */
function diagnosticParams(params: Readonly<Record<string, unknown>>): ClientDiagnosticParams {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(params).filter(
        ([, value]) =>
          typeof value === "string" ||
          Number.isFinite(value) ||
          typeof value === "boolean" ||
          (Array.isArray(value) && value.every((item) => typeof item === "string")),
      ),
    ),
  ) as ClientDiagnosticParams;
}

/**
 * What a failed in-place update of an application page raises, for its release or its preview: a coded
 * error built from the runtime's diagnostic, never the authored thrown value. The runtime's KST_PROGRAM_CLIENT_UPDATE_FAILED
 * becomes KST_APP_CLIENT_UPDATE_FAILED, which carries the project-source repair `fix-client-update` (the program
 * activation ids name nothing the author edits) and the thrown value as `detail` (`failureDetail`); a
 * system-fault cause is raised as itself, since one code has one fault.
 */
function applicationUpdateFailure(
  result: Extract<ClientInterpreterUpdateResult, { readonly ok: false }>,
  hostDiagnostic: ClientStore["hostDiagnostic"],
): unknown {
  const [diagnostic] = result.diagnostics;
  if (diagnostic === undefined)
    return (
      result.cause ??
      new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "application update failed without a diagnostic",
      )
    );
  if (diagnostic.code !== "KST_PROGRAM_CLIENT_UPDATE_FAILED") {
    return new ClientExecutionError(
      diagnostic.code,
      `application update refused (${diagnostic.reason})`,
      "system",
      diagnosticParams(diagnostic.repair.params),
      diagnostic.repair.id,
    );
  }
  const { cause } = result;
  if (cause !== undefined && interpreterCauseFault(cause, hostDiagnostic) === "system")
    return cause;
  const { reason, declaration, causeCode } = diagnostic.repair.params;
  const detail = cause === undefined ? undefined : failureDetail(cause);
  return new ClientExecutionError(
    "KST_APP_CLIENT_UPDATE_FAILED",
    `application in-place update failed and reverted (${reason})${
      detail === undefined ? "" : `: ${detail}`
    }`,
    "user",
    Object.freeze({
      reason,
      ...(declaration === null ? {} : { declaration }),
      ...(causeCode === null ? {} : { causeCode }),
      ...(detail === undefined ? {} : { detail }),
    }),
    "fix-client-update",
  );
}

/**
 * The store's interpreted attachment registrations (`interpreted-attachment-registry.ts`), which
 * its application instance fills when its record carries `attachmentHooks`.
 */
export function interpretedAttachmentsOf(store: ClientStore): InterpretedAttachmentRegistryV1 {
  return interpretedAttachmentRegistryV1(store.identity ?? store);
}

/**
 * The store's interpreted image as attachment activation reads it: its registrations, and whether
 * a declaration slot runs interpreted in the record installed now.
 */
export function interpretedAttachmentBaseOf(store: ClientStore): InterpretedAttachmentBaseV1 {
  const identity = store.identity ?? store;
  return Object.freeze({
    registry: interpretedAttachmentsOf(store),
    runs: (slot: string) => stores.get(identity)?.slots.has(slot as SlotId) === true,
  });
}

/** The store's one graph, created empty: nothing runs until a record installs. */
function graphOf(store: ClientStore): StoreGraph {
  const storeIdentity = store.identity ?? store;
  const existing = stores.get(storeIdentity);
  if (existing !== undefined) return existing;
  let created!: StoreGraph;
  const freshSource = (settled: ObservationSource): ObservationSource =>
    Object.freeze({
      basis: () => (created.freshPending ? ("provisional" as const) : settled.basis()),
    });
  const usage: ClientUsage[] = [];
  const usageTotals = new Map<ClientUsage["phase"], ClientUsage>();
  /** Instances this graph has started; a fresh instance after a refused in-place update is the next. */
  let instances = 0;
  const initialize = (): ClientInterpreterInstance => {
    if (created.disposed)
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "interpreter instance is retired",
      );
    if (created.live !== undefined) return created.live;
    const current = created.prepared;
    if (current === undefined)
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "client graph has no installed record",
      );
    let failed: unknown;
    let initialized = false;
    // A route level's identity names its instance: a fresh instance renders its Router while the
    // predecessor's views stay live until the reveal commits, so their route levels must not
    // claim one identity. An in-place update keeps the instance and so its route levels' state.
    const instance = `instance:${++instances}`;
    /** This instance, once created; the graph runs it while `created.live` is it. */
    let self: ClientInterpreterInstance | undefined;
    // A replaced instance's Router mounts no new level: until the reveal commits, the level of a
    // slot the successor re-lands re-runs against the fresh instance and renders this Router's
    // child outlet again, whose new level would claim the identity of a level still live here.
    const routeComponent: ClientStore["fileRouteComponent"] =
      store.fileRouteComponent === undefined
        ? undefined
        : (slot, identity, params) => {
            const mounted = store.fileRouteComponent!(slot, [instance, ...identity], params);
            return (props: unknown) => (created.live === self ? mounted(props) : undefined);
          };
    const fileRoutes = current.record.hostBindings
      .filter((row) => row.specifier === "@solidjs/router/fs" && row.exportName === "fileRoutes")
      .map((row) => current.values[row.slot]);
    // An interpreted `createRouter` returns the Router with the default "page not found", as a
    // compiled one does (`nativeRouterNotFoundV1`), from its own installed Router library.
    const routers = current.record.hostBindings
      .filter((row) => row.specifier === "@solidjs/router" && row.exportName === "createRouter")
      .map((row) => ({
        create: current.values[row.slot],
        library: current.libraries.get(row.installedLibraryId),
      }));
    // A failed load's actions, and a replaced instance's, leave before this load registers.
    created.journal?.retire();
    if (created.handover !== undefined)
      created.handover.reinstate ??= created.handover.from.retire();
    // The registry of the Router whose `action` the record binds: an installed namespace.
    const journal = (created.journal = routerActionJournal(() => [
      ...created.libraries.values(),
      ...(created.updateLibraries?.values() ?? []),
    ]));
    const result = createClientInterpreterInstance({
      web: current.web,
      execution: current.execution,
      registrations: journal,
      hostRegistry: current.registry,
      ...(store.runtimeTracking === false ? { runtimeTracking: false } : {}),
      // `execution.attachmentHooks`: the record says so; the instance registers attachment hosts
      // and elements in the store's registry.
      ...(current.record.attachmentHooks === true
        ? {
            attachments: {
              registry: interpretedAttachmentsOf(store),
              units: current.units,
            },
          }
        : {}),
      ...(store.observation === undefined
        ? {}
        : {
            observation: {
              page: store.observation,
              source: freshSource(projectObservationSource(created.release)),
              units: current.units,
            },
          }),
      projectComponentProps: (props, site) => {
        const address = interpretedMountSiteOf(site.callNode);
        return address === undefined
          ? props
          : current.web.mergeProps(props, { __karstProgramSite: address });
      },
      invokeHost: (callable, args, invoke, site, componentRun, componentEntry) => {
        const reads = store.managedQueryReads;
        if (reads !== undefined) {
          const read = bindQueryReads(
            reads,
            created.readIndex,
            callable,
            args as unknown[],
            site.readSite,
            site.callNode,
            componentRun,
          );
          if (read !== NOT_READ) return read;
        }
        if (fileRoutes.includes(callable)) {
          return mountedFilePages(
            args[0] as readonly GeneratedFilePage[],
            invoke() as readonly NativeFilePage[],
            routeComponent,
          );
        }
        const router = routers.find((row) => row.create === callable);
        if (router !== undefined) {
          const { useRouteMatches, useLocation } = router.library ?? {};
          if (typeof useRouteMatches !== "function" || typeof useLocation !== "function")
            throw new InterpError(
              "KST_INTERPRETER_EVALUATION_INVALID",
              "installed Router library lacks its route hooks",
            );
          const options = hostedRouterOptions(
            mountedTableOptions(args[0], componentEntry, routeComponent),
            current.web.onCleanup,
          );
          const made = Reflect.apply(callable, undefined, [options, ...args.slice(1)]);
          return store.routerNotFound(made as (props: Record<string, unknown>) => unknown, {
            useRouteMatches: useRouteMatches as NativeRouterNotFoundDepsV1["useRouteMatches"],
            useLocation: useLocation as NativeRouterNotFoundDepsV1["useLocation"],
            createMemo: (compute) => current.web.memo(compute),
          });
        }
        const nativeQueries = queriesOf(created.contributions);
        // The inner `query(...)` call, or the declaration itself for its `withLiveRefresh` wrapper call.
        const callId = site.callNode?.id;
        // The declaration is module-level or in a component body; either way the evaluator names it.
        const declaration = site.nativeDeclaration;
        // An action's constructor call takes its managed binding as its source, as the compiled
        // module's stub replaces that argument; every other use of the source stays a plain call.
        const action =
          declaration === null
            ? undefined
            : actionsOf(created.contributions).find(
                (binding) =>
                  binding.modulePath === declaration.modulePath &&
                  binding.declarationNodeId === declaration.nodeId,
              );
        if (action !== undefined && action.callNodeId === callId) {
          if (callable !== action.constructor)
            throw new InterpError(
              "KST_INTERPRETER_EVALUATION_INVALID",
              "native action constructor differs from installed binding",
            );
          return Reflect.apply(callable, undefined, [action.source, ...args.slice(1)]);
        }
        if (action !== undefined && callable === action.constructor)
          throw new InterpError(
            "KST_INTERPRETER_EVALUATION_INVALID",
            "native action initializer lacks its managed binding",
          );
        const matches = nativeQueries.filter(
          (binding) =>
            binding.modulePath === declaration?.modulePath &&
            binding.declarationNodeId === declaration.nodeId &&
            (binding.callNodeId === callId || binding.declarationNodeId === callId),
        );
        if (matches.length > 1)
          throw new InterpError(
            "KST_INTERPRETER_EVALUATION_INVALID",
            "ambiguous native query declaration binding",
          );
        const binding = matches[0];
        if (binding === undefined) {
          if (
            nativeQueries.some(
              (row) => row.constructor === callable || row.liveRefresh === callable,
            ) &&
            declaration?.kind === "RouterServerQueryDecl"
          ) {
            throw new InterpError(
              "KST_INTERPRETER_EVALUATION_INVALID",
              "native query initializer lacks its admitted readonly binding",
            );
          }
          return invoke();
        }
        const wrapperCall = binding.callNodeId !== callId;
        // A wrapper call whose unit row named no wrapper binding would leave the inner query correlated.
        if (wrapperCall && binding.liveRefresh === undefined) {
          throw new InterpError(
            "KST_INTERPRETER_EVALUATION_INVALID",
            "native query live-refresh wrapper lacks its installed binding row",
          );
        }
        if (callable !== (wrapperCall ? binding.liveRefresh : binding.constructor)) {
          throw new InterpError(
            "KST_INTERPRETER_EVALUATION_INVALID",
            wrapperCall
              ? "native query live-refresh wrapper differs from installed binding"
              : "native query constructor differs from installed binding",
          );
        }
        const values = bindingValues.get(binding) ?? {};
        bindingValues.set(binding, values);
        const held = wrapperCall ? values.wrapped : values.inner;
        if (held !== undefined) return held.value;
        // The inner `query(source, name)` goes through the transport key rule, as a compiled stub's
        // `_$queryFactory` does: a tuple Router's JSON key cannot tell apart (a Date and its ISO
        // text) gets the typed key the host derives when it admits the read's key.
        const query = wrapperCall
          ? invoke()
          : createTransportQuery(
              callable as Parameters<typeof createTransportQuery>[0],
              args[0] as (...values: readonly unknown[]) => unknown,
              args[1] as string,
            );
        // The public query is the declaration's value: the wrapper's result when it has one.
        if (binding.liveRefresh === undefined || wrapperCall) binding.correlate(query);
        if (wrapperCall) values.wrapped = { value: query };
        else values.inner = { value: query };
        return query;
      },
      ...(current.sourceOrigins === undefined ? {} : { sourceOrigins: current.sourceOrigins }),
      view: current.view,
      profile: current.profile,
      multipleViews: true,
      onComponentError: (declaration, cause) => {
        if (!created.restoring) store.onComponentError?.(declaration, cause);
      },
      onComponentRun: (declaration) => store.onComponentRun?.(declaration),
      hostDiagnostic: store.hostDiagnostic,
      // An `await` continuation or a closure of a run an update retired (a preview's run after its
      // end, a predecessor's after a release) refuses KST_INTERPRETER_EVALUATION_INVALID `superseded-run` to its own call
      // only; the instance keeps running, as a program mount does.
      onRefused: () => undefined,
      onRetiredCall: (refusal, declaration) => store.onRetiredCall?.(refusal, declaration),
      identity: {
        activationId: current.execution.executionId,
        revisionId: current.execution.executionId,
      },
      resolveEnvironment: () => {
        throw new InterpError("KST_INTERPRETER_EVALUATION_INVALID", "unqualified environment slot");
      },
      resolveExternal: (slot) =>
        created.externals(`${slot.from.modulePath}#${slot.from.localName}`),
      ...(created.resolveCrossHost === undefined
        ? {}
        : { resolveCrossHost: (slot) => created.resolveCrossHost!(slot) }),
      onFailure: (failure) => {
        failed = failure.cause ?? failure.diagnostic;
        if (created.prepared === current) created.failure = failed;
        // Initialization throws its failure to the caller; a later stop has no caller.
        if (initialized) store.onStopped?.(failure.diagnostic);
      },
      onUsage: (row) => {
        const observed: ClientUsage = Object.freeze({
          ...row,
          phase: row.phase === "component" ? "render" : row.phase,
        });
        usage.push(observed);
        if (usage.length > 128) usage.shift();
        const previous = usageTotals.get(observed.phase);
        usageTotals.set(
          observed.phase,
          Object.freeze({
            phase: observed.phase,
            fuel: (previous?.fuel ?? 0) + observed.fuel,
            allocation: (previous?.allocation ?? 0) + observed.allocation,
          }),
        );
      },
    });
    if (!result.ok || failed !== undefined) {
      // The failed load's urls go back now, before its disposal deletes them (the Router's
      // cleanup); a creation that throws leaves them to the next load or the transaction's abort.
      journal.retire();
      created.journal = undefined;
      if (!result.ok) throw result.failure.cause ?? result.failure.diagnostic;
      result.instance.dispose();
      throw failed;
    }
    initialized = true;
    self = result.instance;
    return (created.live = result.instance);
  };
  const runOwned = <T>(run: (dispose: () => void) => T): T => {
    if (store.runOwned === undefined) return run(() => undefined);
    return store.runOwned((dispose) => {
      created.ownedDisposers.push(dispose);
      return run(dispose);
    });
  };
  const live = (): ClientInterpreterInstance => created.live ?? runOwned(initialize);
  const fallbackNode = {};
  const fallbackPlacement: ClientPlacement = Object.freeze({
    key: fallbackNode,
    node: fallbackNode,
    run: Object.freeze([undefined, 0] as const),
    onRelease: () => undefined,
    mount: "other",
  });
  const webOf = () => created.prepared!.web;
  /** Dispose a view nobody claims any more; a view another key or a replaced instance took is left alone. */
  const retire = (
    placed: Map<string | object, PlacedView>,
    key: string | object,
    view: PlacedView,
  ): void => {
    if (placed.get(key) !== view) return;
    placed.delete(key);
    view.hold?.();
    view.hold = undefined;
    const index = created.ownedDisposers.indexOf(view.dispose);
    if (index >= 0) created.ownedDisposers.splice(index, 1);
    view.dispose();
  };
  const listen = (
    placed: Map<string | object, PlacedView>,
    key: string | object,
    view: PlacedView,
    claimant: ClientPlacement,
  ): void => {
    claimant.onRelease((release) => {
      if (view.claimant !== claimant || placed.get(key) !== view) return;
      view.released = true;
      if (release !== "dispose" && !view.repeated && store.holdUntilSweep !== undefined) {
        view.hold = store.holdUntilSweep(() => {
          view.hold = undefined;
          retire(placed, key, view);
        }, release === "settle");
      } else {
        retire(placed, key, view);
      }
    });
  };
  const render = (
    placed: Map<string | object, PlacedView>,
    key: string | object,
    entry: string,
    props: unknown,
    claimant: ClientPlacement,
    instance: ClientInterpreterInstance,
    repeated = false,
  ): unknown => {
    let setProps!: (props: unknown) => void;
    let dispose!: () => void;
    const instanceKey = {};
    const placing = webOf().getOwner() as ContextOwner | null;
    // Its root's record is its own copy, whose boundary forwards to the placing owner's: a
    // successor placement hands it its boundary and provider values (`adopt`).
    const boundary =
      placing === null ? undefined : new ClaimantBoundary(webOf().boundaryKey, placing);
    let root: ContextOwner | null = null;
    const value = runOwned((disposeRoot) => {
      dispose = disposeRoot;
      root = webOf().getOwner() as ContextOwner | null;
      if (root !== null && boundary !== undefined) {
        root._context = boundary.context(root._context);
        // A view kept inside another view's records takes their new values (`retargetContexts`).
        const { roots } = contextLedgerOf(webOf().setContextHook);
        const detached = root;
        roots.set(detached, placing!);
        webOf().onCleanup(() => roots.delete(detached));
      }
      const [current, setCurrent] = webOf().createSignal(props, { ownedWrite: true }) as [
        () => unknown,
        (next: unknown) => void,
      ];
      setProps = (next) => {
        setCurrent(() => next);
      };
      return instance.render(
        entry,
        webOf().mergeProps(current) as object,
        instanceKey,
        claimant.mount,
      );
    });
    if (created.failure !== undefined) throw created.failure;
    const view: PlacedView = {
      entryId: entry,
      instanceKey,
      context: placing?._context,
      root,
      boundary,
      value,
      setProps,
      dispose,
      claimant,
      released: false,
      hold: undefined,
      repeated,
    };
    placed.set(key, view);
    listen(placed, key, view, claimant);
    return value;
  };
  /**
   * `view` now sits under `placing`: its boundary forwards there, and its records take the values
   * of `placing`'s, as do those of the views and library instances kept inside it; the instances
   * that read a changed value re-run with their state.
   */
  const adopt = (view: PlacedView, placing: ContextOwner | null): void => {
    view.boundary?.retarget(placing);
    if (placing === null || view.root === null) return;
    view.context = placing._context;
    const ledger = contextLedgerOf(webOf().setContextHook);
    ledger.roots.set(view.root, placing);
    const readers = retargetContexts(
      ledger,
      view.root,
      placing._context,
      new Set([webOf().boundaryKey]),
    );
    if (readers !== undefined) created.live?.rereadContexts(readers);
  };
  const handle: ApplicationClientInstance = Object.freeze({
    read: (path: string, name: string) => live().read(path, name),
    get lastUpdate() {
      return created.live?.lastUpdate;
    },
    view: (entry: string, props: unknown) => {
      const claimant = store.currentPlacement?.() ?? fallbackPlacement;
      const instance = live();
      const placed = created.placed;
      const existing = placed.get(claimant.key);
      if (existing === undefined)
        return render(placed, claimant.key, entry, props, claimant, instance);
      if (existing.entryId !== entry)
        throw new InterpError(
          "KST_INTERPRETER_EVALUATION_INVALID",
          "an interpreted placement changed its entry",
        );
      // The same node re-running its body keeps its view.
      if (existing.claimant.node === claimant.node) return existing.value;
      const [placing, pass] = existing.claimant.run;
      if (
        !existing.released &&
        placing !== undefined &&
        placing === claimant.run[0] &&
        pass === claimant.run[1]
      ) {
        // A second call of one site in one run (an `Array.map`): a distinct instance with stock
        // lifetime, and the first call's view is no longer resumable by a later run.
        existing.repeated = true;
        return render(placed, claimant.node, entry, props, claimant, instance, true);
      }
      if (existing.repeated) {
        retire(placed, claimant.key, existing);
        return render(placed, claimant.key, entry, props, claimant, instance);
      }
      const owner = webOf().getOwner() as ContextOwner | null;
      // A successor placed under other contexts (a re-run layout that gained or lost a provider):
      // a context its owners lack, or name, cannot be given to them, so a new view takes the new
      // ones, and the retired view's state is reported reset.
      if (!sameContexts(existing.context, owner?._context)) {
        instance.resetView(existing.instanceKey);
        retire(placed, claimant.key, existing);
        return render(placed, claimant.key, entry, props, claimant, instance);
      }
      // The successor node of a re-run placing body: adopt the view, its state and DOM.
      existing.hold?.();
      existing.hold = undefined;
      existing.released = false;
      existing.claimant = claimant;
      existing.setProps(props);
      listen(placed, claimant.key, existing, claimant);
      adopt(existing, owner);
      return existing.value;
    },
    usage,
    dispose: () => {
      if (created.disposed) return;
      try {
        abortPreview(created, "disposed")();
        created.journal?.retire();
        if (created.handover?.reinstate === undefined) created.handover?.from.retire();
        created.journal = created.handover = undefined;
        created.live?.dispose(created.ownedDisposers);
      } finally {
        // Retention ends with the store: the running instance and its reuse caches,
        // unit cells and views are released; nothing runs or installs on a disposed graph.
        created.disposed = true;
        created.live = undefined;
        created.prepared = undefined;
        created.contributions = new Map();
        created.reads = NO_READS;
        created.readIndex = new Map();
        created.unitCells = EMPTY_CELLS;
        created.externals = unresolvedExternal;
        created.resolveCrossHost = undefined;
        created.slots = NO_SLOTS;
        created.libraries = NO_LIBRARIES;
        created.ownedDisposers = [];
        created.placed = new Map();
      }
    },
  });
  created = {
    prepared: undefined,
    release: undefined,
    freshPending: false,
    contributions: new Map(),
    reads: NO_READS,
    readIndex: new Map(),
    externals: unresolvedExternal,
    resolveCrossHost: undefined,
    unitCells: EMPTY_CELLS,
    slots: NO_SLOTS,
    libraries: NO_LIBRARIES,
    updateLibraries: undefined,
    live: undefined,
    journal: undefined,
    handover: undefined,
    usage,
    usageTotals,
    handle,
    disposed: false,
    ownedDisposers: [],
    placed: new Map(),
    failure: undefined,
    restoring: false,
  };
  stores.set(storeIdentity, created);
  store.onDispose?.(handle.dispose);
  return created;
}

/** The record a graph transaction moves the store's graph to, with its complete contribution set. */
interface GraphSuccessor {
  readonly prepared: PreparedApplicationClient;
  readonly release: ObservationReleaseV1 | undefined;
  readonly externals: (slot: string) => unknown;
  readonly contributions: Contributions;
  readonly reads: ReadBindings;
  readonly unitCells: ReadonlyMap<string, ApplicationClientContribution>;
  readonly slots: ReadonlySet<SlotId>;
  readonly libraries: ReadonlyMap<string, InterpretedLibraryNamespace>;
  /** The successor message's record-keyed evidence; null for none. */
  readonly correspondence: InterpreterRecordCorrespondenceV1 | null;
  /** The install found the running instance cannot take `prepared` in place (KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE). */
  readonly replacesInstance: boolean;
}

/**
 * The state correspondence of one in-place move: the issuer's record-keyed evidence, which must
 * name exactly the running record and the successor. Without it the update carries no state proof
 * and every state primitive resets with a coded KST_CLIENT_STATE_RESET.
 */
function correspondenceOf(
  previous: PreparedApplicationClient,
  next: PreparedApplicationClient,
  evidence: InterpreterRecordCorrespondenceV1 | null | undefined,
): InterpreterStateCorrespondenceV1 | undefined {
  const before = previous.sourceOrigins,
    after = next.sourceOrigins;
  if (evidence === undefined || evidence === null || before === undefined || after === undefined)
    return undefined;
  if (evidence.previous !== previous.recordId || evidence.next !== next.recordId) {
    throw new InterpError(
      "KST_INTERPRETER_EVALUATION_INVALID",
      "state evidence names different installed NF records",
    );
  }
  return deriveInterpreterStateCorrespondenceFromRecordsV1({
    previous: { recordId: previous.recordId, origins: before },
    next: { recordId: next.recordId, origins: after },
    evidence,
  });
}

/**
 * The staged graph transaction: `apply` moves the graph to `next` (in place when an instance runs,
 * fresh when the install found the in-place update unsupported, empty for a retirement), `commit`
 * retires a replaced instance, `abort` restores the predecessor's record, cells and instance
 * exactly. An open preview ends at `apply` (`endPreviewForRelease`): the update re-runs what it
 * re-ran, from the saved record's state; `abort` does not restore it.
 *
 * The fresh decision is the install's, not the reveal's: the loader re-runs every slot only for a
 * successor the install marked. Going fresh here on an unmarked refusal would leave the views of
 * unchanged slots rendering through a disposed instance, so that refusal fails the reveal.
 */
function graphTransaction(
  store: ClientStore,
  holder: StoreGraph,
  next: GraphSuccessor | null,
): ClientGraphTransaction {
  const savedOf = () => ({
    prepared: holder.prepared,
    release: holder.release,
    externals: holder.externals,
    resolveCrossHost: holder.resolveCrossHost,
    contributions: holder.contributions,
    reads: holder.reads,
    readIndex: holder.readIndex,
    unitCells: holder.unitCells,
    slots: holder.slots,
    libraries: holder.libraries,
  });
  // The saved record's, read once `apply` ended an open preview, which holds its own contributions.
  let previous = savedOf();
  const successorCrossHost = next === null ? undefined : crossHostOf(next.contributions);
  const previousLive = holder.live;
  const previousJournal = holder.journal;
  const previousOwners = holder.ownedDisposers;
  const previousPlaced = holder.placed;
  const previousFailure = holder.failure;
  let fresh = false;
  let attempt: ClientInterpreterUpdateTransaction | undefined;
  let applied = false;
  let settled = false;
  /** Ends the parking of the query entries the re-run components' reads hold. */
  let finishReadReplacement = (): void => undefined;
  return {
    apply() {
      if (applied || settled) return;
      applied = true;
      // An open preview stays painted until here and ends in this task, before the graph moves:
      // the update below begins from the saved record, and a fresh instance replaces the one
      // that holds the preview. An entry slot it defined that the release has too stays: the
      // release added and reserved it, and a Router on its page renders it before the patch lands.
      let rerunSaved = (): void => undefined;
      try {
        [finishReadReplacement, rerunSaved] = endPreviewForRelease(
          holder,
          (slot) => next?.slots.has(slot) === true,
        );
      } finally {
        previous = savedOf();
      }
      try {
        // Only an in-place update takes the displaced preview's re-runs; otherwise the saved record
        // re-runs now, over its own contributions and instance, before the graph moves from them.
        if (
          holder.live === undefined ||
          previous.prepared === undefined ||
          next === null ||
          next.replacesInstance
        )
          rerunSaved();
        holder.contributions = next?.contributions ?? new Map();
        holder.reads = next?.reads ?? NO_READS;
        holder.readIndex = readIndexOf(holder.reads);
        if (
          holder.live !== undefined &&
          previous.prepared !== undefined &&
          (next === null || next.replacesInstance)
        ) {
          if (next !== null) workCount("client-runtime.application-update.refused");
          fresh = true;
          holder.freshPending = true;
          holder.live = undefined;
          holder.handover = previousJournal && { from: previousJournal };
          holder.journal = undefined;
          holder.ownedDisposers = [];
          holder.placed = new Map();
          holder.failure = undefined;
        } else if (holder.live !== undefined && previous.prepared !== undefined && next !== null) {
          const { prepared } = next;
          const stateCorrespondence = correspondenceOf(
            previous.prepared,
            prepared,
            next.correspondence,
          );
          const { reevaluate, rerun } = rebindingDeclarationsOf(
            previous.contributions,
            next.contributions,
            previous.reads,
            next.reads,
            prepared.view,
          );
          // A component re-run closes its reads before its successor run opens them again: their
          // query entries stay parked, not closed, until the reveal settles.
          const readOwners = new Set(
            [...readListOf(previous.reads), ...readListOf(next.reads)].map(
              (binding) => binding.ownerSlot,
            ),
          );
          if (readOwners.size > 0 && store.managedQueryReads !== undefined) {
            const finishPreview = finishReadReplacement;
            const finishOwn = store.managedQueryReads.beginReplacement([...readOwners]);
            finishReadReplacement = () => {
              try {
                finishOwn();
              } finally {
                finishPreview();
              }
            };
          }
          holder.updateLibraries = next.libraries;
          try {
            attempt = workTimed("client-runtime.begin-update", () =>
              holder.live!.beginUpdate({
                execution: prepared.execution,
                view: prepared.view,
                revisionId: prepared.execution.executionId,
                ...(reevaluate.length === 0 ? {} : { reevaluate }),
                ...(rerun.length === 0 ? {} : { rerun }),
                ...(prepared.sourceOrigins === undefined
                  ? {}
                  : { sourceOrigins: prepared.sourceOrigins }),
                ...(stateCorrespondence === undefined ? {} : { stateCorrespondence }),
                observation: {
                  units: prepared.units,
                  source: projectObservationSource(next.release),
                },
                resolveEnvironment: () => {
                  throw new InterpError(
                    "KST_INTERPRETER_EVALUATION_INVALID",
                    "unqualified environment slot",
                  );
                },
                ...(successorCrossHost === undefined
                  ? {}
                  : { resolveCrossHost: successorCrossHost }),
                // A failing attempt reverts inside this call, before the release aborts: the
                // predecessor's runs re-run over its own reads and cells.
                onRevert: () => {
                  holder.contributions = previous.contributions;
                  holder.reads = previous.reads;
                  holder.readIndex = previous.readIndex;
                },
              }),
            );
          } finally {
            holder.updateLibraries = undefined;
          }
          if (!attempt.result.ok)
            throw applicationUpdateFailure(attempt.result, store.hostDiagnostic);
        }
        holder.prepared = next?.prepared;
        holder.release = next?.release;
        holder.externals = next?.externals ?? unresolvedExternal;
        holder.resolveCrossHost = successorCrossHost;
        holder.unitCells = next?.unitCells ?? EMPTY_CELLS;
        holder.slots = next?.slots ?? NO_SLOTS;
        holder.libraries = next?.libraries ?? NO_LIBRARIES;
      } catch (error) {
        // An update refused or thrown before it ran reverts nothing: the saved record re-runs
        // below over its own reads.
        holder.contributions = previous.contributions;
        holder.reads = previous.reads;
        holder.readIndex = previous.readIndex;
        throw error;
      } finally {
        // Whatever the apply threw, the displaced preview's re-runs are made.
        rerunSaved();
      }
    },
    commit() {
      if (settled) return;
      settled = true;
      try {
        attempt?.commit();
      } finally {
        finishReadReplacement();
      }
      if (fresh) {
        holder.freshPending = false;
        // The fresh instance's output, provisional until now, resolves in the committed release.
        store.observation?.host.queue({ kind: "bases" });
        // Nothing loaded: the replaced instance's urls go back now.
        if (holder.handover?.reinstate === undefined) holder.handover?.from.retire();
        holder.handover = undefined;
        // The predecessor remains available for rollback until the whole native reveal succeeds.
        previousLive?.dispose(previousOwners);
      }
    },
    abort() {
      if (settled) return;
      settled = true;
      if (fresh) {
        holder.freshPending = false;
        const abandoned = holder.live;
        // The abandoned load's urls go back before its disposal deletes them (the Router's
        // cleanup), then the replaced instance's actions return.
        holder.journal?.retire();
        abandoned?.dispose(holder.ownedDisposers);
        holder.handover?.reinstate?.();
        holder.handover = undefined;
        holder.journal = previousJournal;
        holder.live = previousLive;
        holder.ownedDisposers = previousOwners;
        holder.placed = previousPlaced;
        holder.failure = previousFailure;
      }
      holder.contributions = previous.contributions;
      holder.reads = previous.reads;
      holder.readIndex = previous.readIndex;
      holder.prepared = previous.prepared;
      holder.release = previous.release;
      holder.externals = previous.externals;
      holder.resolveCrossHost = previous.resolveCrossHost;
      holder.unitCells = previous.unitCells;
      holder.slots = previous.slots;
      holder.libraries = previous.libraries;
      try {
        attempt?.abort();
      } finally {
        finishReadReplacement();
      }
    },
  };
}

/** The body an interpreted entry's slot registers: the entry's view in the store's live instance. */
export function interpretedEntryBody(
  handle: ApplicationClientInstance,
  entryId: string,
): (props: unknown) => unknown {
  return (props: unknown) => handle.view(entryId, props);
}

/**
 * The store's graph as the install operation (`installInterpreterInstance`) sees it: the stable
 * handle slot bodies render and read through, the running record install's committed state, and
 * the staged transaction that moves the graph to a successor record.
 */
export interface InterpretedGraph {
  /** The record the store runs (its last committed install); undefined before the first. */
  readonly recordId: NfRecordId | undefined;
  /** The running instance: the next install reuses its unchanged units' preparation. Undefined once disposed. */
  readonly prepared: PreparedInterpreterInstance | undefined;
  readonly handle: ApplicationClientInstance;
  readonly libraries: ReadonlyMap<string, InterpretedLibraryNamespace>;
  readonly unitCells: ReadonlyMap<string, ApplicationClientContribution>;
  /** The running units' bound read rows, by unit id: an unchanged unit keeps its bindings. */
  readonly reads: ReadonlyMap<NfUnitId, readonly ApplicationNativeReadBinding[]>;
  readonly slots: ReadonlySet<SlotId>;
  /** The store's managed query read capability, which binds the units' read rows. */
  readonly managedQueryReads: ClientManagedQueryReads | undefined;
  /**
   * Whether the running instance cannot take `next` in place (its KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE check, which runs
   * nothing), against the saved record: an open preview stays painted, and the release aborts
   * it at `apply`.
   */
  readonly replacesInstance: (next: PreparedInterpreterInstance) => boolean;
  readonly stage: (next: InterpretedGraphSuccessor) => ClientGraphTransaction;
}
export interface InterpretedGraphSuccessor {
  readonly prepared: PreparedInterpreterInstance;
  /** The project release of `prepared`: its output's observation basis. */
  readonly release: ObservationReleaseV1 | undefined;
  readonly externals: (slot: string) => unknown;
  /** Complete: every unit of `prepared`, including units the patch does not re-land. */
  readonly unitCells: ReadonlyMap<string, ApplicationClientContribution>;
  /** Complete: every unit's bound read rows, by unit id. */
  readonly reads: ReadonlyMap<NfUnitId, readonly ApplicationNativeReadBinding[]>;
  readonly slots: ReadonlySet<SlotId>;
  readonly correspondence: InterpreterRecordCorrespondenceV1 | null;
  /** The install's `replacesInstance(prepared)` answer. */
  readonly replacesInstance: boolean;
}

export function interpretedGraphOf(store: ClientStore): InterpretedGraph {
  const holder = graphOf(store);
  return Object.freeze({
    get recordId() {
      return holder.prepared?.recordId;
    },
    get prepared() {
      return holder.prepared;
    },
    handle: holder.handle,
    get libraries() {
      return holder.libraries;
    },
    get unitCells() {
      return holder.unitCells;
    },
    get slots() {
      return holder.slots;
    },
    get reads() {
      return holder.reads;
    },
    managedQueryReads: store.managedQueryReads,
    replacesInstance: (next: PreparedInterpreterInstance) => {
      if (holder.disposed || holder.live === undefined || holder.prepared === undefined)
        return false;
      return (
        holder.live.updateRefusal({ execution: next.execution, view: next.view })?.code ===
        "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE"
      );
    },
    stage: (next: InterpretedGraphSuccessor) => {
      if (!isPreparedInterpreterInstance(next.prepared))
        throw new InterpError(
          "KST_INTERPRETER_EVALUATION_INVALID",
          "client activation requires retained host qualification",
        );
      return graphTransaction(store, holder, {
        prepared: next.prepared,
        release: next.release,
        externals: next.externals,
        contributions: new Map([...next.unitCells].map(([key, cells]) => [`unit:${key}`, cells])),
        reads: next.reads,
        unitCells: next.unitCells,
        slots: next.slots,
        libraries: next.prepared.libraries,
        correspondence: next.correspondence,
        replacesInstance: next.replacesInstance,
      });
    },
  });
}

/** The record the store's graph runs, without creating a graph; undefined when it runs none. */
export function runningInterpretedRecord(store: ClientStore): NfRecordId | undefined {
  return stores.get(store.identity ?? store)?.prepared?.recordId;
}

/**
 * A committed release that names the record the store runs: the record's code keeps running, and
 * its page observation resolves to `release` (an ESM edit beside it moves the client image).
 */
export function adoptInterpretedReleaseV1(store: ClientStore, release: ObservationReleaseV1): void {
  const holder = stores.get(store.identity ?? store);
  if (
    holder?.prepared === undefined ||
    (holder.release?.versionId === release.versionId &&
      holder.release.clientImageId === release.clientImageId)
  )
    return;
  holder.release = release;
  holder.live?.observeSource(projectObservationSource(release));
}

/**
 * The retirement of the store's running instance, for a release whose manifest names no record
 * (every module became ESM): no slots, every running interpreted slot removed, and at commit the
 * running instance disposed and the graph empty. Undefined when the store runs no record.
 */
export function retireInterpreterInstance(
  store: ClientStore,
): InterpretedSlotSuccessor | undefined {
  const holder = stores.get(store.identity ?? store);
  if (holder?.prepared === undefined) return undefined;
  return Object.freeze({
    recordId: null,
    slots: new Map(),
    removed: Object.freeze([...holder.slots]),
    graph: () => graphTransaction(store, holder, null),
  });
}

/**
 * Install a successor's slots into a live client without a patch (a cold open): build every
 * slot's body through `ports`, move the graph, then define the bodies. A refusal leaves the graph
 * and the store's slots as they were.
 */
export function defineInterpretedSlots(
  successor: InterpretedSlotSuccessor,
  client: { readonly _$define: (slot: SlotId, body: unknown) => void },
  ports: InterpretedSlotPorts,
): void {
  const bodies = [...successor.slots].map(
    ([slot, registration]) => [slot, registration.register(ports)] as const,
  );
  const transaction = successor.graph();
  try {
    transaction.apply();
    for (const [slot, body] of bodies) client._$define(slot, body);
    transaction.commit();
  } catch (error) {
    transaction.abort();
    throw error;
  }
}
