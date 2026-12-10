// @vitest-environment jsdom
/**
 * Interpreted component query reads (the interpreted single-flight plan, stage 6): a unit's read
 * rows (`NfQueryReadRowV1`) bind each component read through the store's managed query capability,
 * once per component run, and a read with no row makes an action answer directly. Rows are built
 * here from the module NF the way the census spells `occurrencePath`, or taken from the census the
 * server derives (`censusRowsOf`) with this file's query identities.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import * as solid from "solid-js";
import * as web from "@solidjs/web";
import {
  action,
  createRouter,
  memoryHistory,
  query as routerQuery,
  revalidate,
} from "@solidjs/router";
import { SINGLE_FLIGHT_HEADER } from "@solidjs/web/server-functions/client";
import { createTransportQuery, encodeTransportTuple } from "@karst/server-operation";
import { queryVersionId } from "@karst/server-operation/query";
import { normalizeProjectModules } from "@karst/nf-transform";
import {
  defineInterpretedSlots,
  interpretedGraphOf,
  previewInterpretedCandidate,
  revertClientPreview,
  type ClientStore,
  type PreviewTransport,
} from "@karst/client-runtime/application-client";
import { previewTransportBinder } from "../../client-runtime/src/image/interpreted-delivery";
import { installInterpreterInstance } from "@karst/client-runtime/shared-client-adapter";
import {
  interpretedSlotPorts,
  type InterpretedSlotPorts,
  type InterpretedSlotSuccessor,
} from "@karst/client-runtime/interpreted-slot-successor";
import {
  createHttpInvocationTransport,
  createInvocationTransportPort,
} from "@karst/client-runtime";
import { createSolidSingleFlightAdapter } from "../../client-runtime/src/image/single-flight";
import {
  admitPatchManifest,
  asReleaseImageId,
  certifiedSourceTargetV1,
  clientDataUrl,
  clientModuleUrl,
  currentClientApplicationPlanV1,
  emptyRuntimeSignalPlanV1,
  nfRecordIdOf,
  nfUnitIdOf,
  type InterpreterRecordCorrespondenceV1,
  type NativeServerIdentitiesV1,
  type NfRecordId,
  type NfUnitId,
  type ReleaseImageId,
  type SlotId,
} from "@karst/atlas";
import {
  childAt,
  decodeNfRecordV1,
  decodeNfUnitV1,
  encodeNfRecordV1,
  encodeNfUnitV1,
  forEachChild,
  NO_CATALOG_RECORDS_V1,
  type DecodedNfUnitV1,
  type NfQueryReadRowV1,
  type NormNode,
} from "@karst/nf-core";
import { Call, ChainCall, Ident } from "@karst/nf-core/nodes";
import type { PreparedNfRecord } from "@karst/nf-interpreter";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { deriveProject } from "../../authoring/src/project-derive";
import { createServerIdentityCell } from "../../client-runtime/src/image/server-identities";
import { installClientExecution } from "../../client-runtime/src/image/install";
import { createAdmittedServerOperationRuntime } from "../../client-runtime/src/image/admitted-server-operation";
import { applyReservedPatch, createPatchLoader } from "../../client-runtime/src/image/patch-loader";
import {
  beginManagedQuerySubscriberReplacement,
  beginNativeRouterQueryBindings,
  captureManagedQueryView,
  installRouterRevalidate,
  managedQueryViewAnswersDirectly,
  nativeRouterQueryBinderFor,
  noteRouterHydration,
  resetRouterHydrationForTest,
  revalidateChangedNativeQuerySources,
  revalidateRouterQueries,
  setManagedQueryServerSide,
  settleManagedQuerySingleFlight,
} from "../../client-runtime/src/image/managed-query-read";
import { managedActionIdentities } from "../../client-runtime/test/image/server-identities-fixture";
import {
  ClientExecutionError,
  markComponentCause,
  markServerAnswer,
} from "../../client-runtime/src/execution-error";
import { anySlotFailing, readMarkCountForTest } from "../../client-runtime/src/image/faults";
import {
  resetUnavailableReadsForTest,
  setUnavailableReadRefresh,
  setUnavailableReadsHealed,
  UNAVAILABLE_READ_RETRY_MS,
} from "../../client-runtime/src/read-availability";
import type { LoaderDiagnostic } from "../../client-runtime/src/image/patch-loader";
import { prepareApplicationClient } from "../src/compile/application-interpreter";
import type { NativeRouterQueryStub } from "../src/compile/contracts";
import type { InterpretedClientTransportV1 } from "../src/compile/interpreted-client-transport";

/**
 * One entry of this file's Router `query` stand-in, as Router keeps it: the answer, when it was
 * fetched (`-Infinity` once revalidated), the tracked readers that hold it, and its version
 * signal, which tracked readers read and a revalidation writes.
 */
type CachedQuery = {
  value: unknown;
  at: number;
  readers: number;
  readonly track: () => number;
  readonly bump: () => void;
};
/** The stand-in's cache, shared by every `query` of a key as Router's is; Router's `revalidate` cannot see it. */
const routerCache = new Map<string, CachedQuery>();
/** The stand-in's `Date.now()`: a test moves it past Router's 5 s window. */
let routerNow = 0;
/** Router's `PRELOAD_TIMEOUT`: an entry no tracked reader holds serves reads this long. */
const ROUTER_UNTRACKED_MS = 5_000;
/** Each Router revalidation's selection, in order; `*` for every key. */
const revalidations: string[][] = [];
/**
 * Router's `revalidate(key)` makes the next call of each query whose cache key starts with `key`
 * (or one of its entries) fetch again, and re-runs the entry's tracked readers.
 */
const revalidateQueries = (key?: string | string[]) => {
  const selection = key === undefined ? undefined : Array.isArray(key) ? key : [key];
  revalidations.push(selection ?? ["*"]);
  for (const [cacheKey, cached] of routerCache)
    if (selection === undefined || selection.some((prefix) => cacheKey.startsWith(prefix))) {
      cached.at = Number.NEGATIVE_INFINITY;
      cached.bump();
    }
  return revalidate(key);
};
/**
 * The document's hydration payload (`_$HY.r`) by cache key: a read whose entry is not fresh takes
 * its value with no fetch, stamped at boot (0), and the entry leaves the payload.
 */
const routerPayload = new Map<string, unknown>();
/** The call the patched Router makes with each key a read takes from the payload. */
let adoptedFromPayload: ((key: string) => void) | undefined;
installRouterRevalidate(revalidateQueries, (adopted) => {
  adoptedFromPayload = adopted;
});

const native = Object.freeze({ ...web, ...solid });
const defaults = {
  defaultExecutor: { client: "interpreter", server: "interpreter" },
  interpreterProfile: "relaxed",
} as const;
const vehicle = { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true };
const projectId = `npr2_b3:${"a".repeat(32)}` as const;
const libraryHash = `b3:${"1".repeat(32)}`;
const imageA = asReleaseImageId(`b3:${"a".repeat(32)}`);
const imageB = asReleaseImageId(`b3:${"b".repeat(32)}`);
const keyOf = (serverReferenceId: string) => `key:${serverReferenceId}`;
const referenceOf = (callableKey: string) => callableKey.slice("key:".length);
const MAIN = "app/main.tsx";
const LEAF = "route-board";
type Files = Readonly<Record<string, string>>;

/** `tasks(key)` takes one string; `count()` takes none (a value-role read drops its host's arguments). */
const QUERIES = [
  {
    name: "tasks",
    querySiteId: "site-tasks",
    queryId: "query-tasks",
    reference: "sr-load",
    contract: { arguments: { elements: [{ kind: "string" }] }, result: { kind: "string" } },
  },
  {
    name: "count",
    querySiteId: "site-count",
    queryId: "query-count",
    reference: "sr-count",
    contract: { arguments: { elements: [] }, result: { kind: "string" } },
  },
] as const;
const queryNamed = (name: string) => QUERIES.find((row) => row.name === name)!;
const TABLE: NativeServerIdentitiesV1 = Object.freeze({
  revision: 2,
  callables: QUERIES.map((row) => ({
    callableKey: keyOf(row.reference),
    serverReferenceId: row.reference,
  })),
  actions: [],
  queries: QUERIES.map((row) => ({
    queryId: row.queryId,
    queryVersion: "v1",
    sourceServerReferenceId: row.reference,
    routerKey: row.name,
    declarationId: row.querySiteId,
  })),
  routes: [],
  optimisticMappings: [],
});
/**
 * `TABLE` after an edit that moves `load`'s reference id to `reference` (its body, or a declaration
 * it reaches): its callable key and plan stay, as a release table records it. The edit moves the
 * function's version, which the reference id and the query version both hash, so a moved reference
 * comes with a moved query version; `"sr-load"` is the table unchanged.
 */
const tableWith = (reference: string): NativeServerIdentitiesV1 =>
  Object.freeze({
    ...TABLE,
    callables: TABLE.callables.map((row) =>
      row.serverReferenceId === "sr-load" ? { ...row, serverReferenceId: reference } : row,
    ),
    queries: TABLE.queries.map((row) =>
      row.sourceServerReferenceId === "sr-load"
        ? {
            ...row,
            sourceServerReferenceId: reference,
            queryVersion: reference === "sr-load" ? row.queryVersion : `v1:${reference}`,
          }
        : row,
    ),
  });
const EDITED_LOAD = "sr-load-edited";
const EDITED_TABLE = tableWith(EDITED_LOAD);
const transport = {
  declarations: [
    {
      def: `${MAIN}#<module-scope>`,
      nativeRouterQueryUses: QUERIES.map(
        (row) =>
          ({
            ownerSlot: `${MAIN}#<module-scope>`,
            emittedName: `_$${row.name}`,
            publicQueryEmittedName: `_$${row.name}Public`,
            querySiteId: row.querySiteId,
            queryId: row.queryId,
            sourceCallableKey: keyOf(row.reference),
            routerKey: row.name,
            contract: row.contract,
          }) as unknown as NativeRouterQueryStub,
      ),
    },
  ],
  recordNames: new Map(),
  fileRemaps: new Map([[MAIN, new Map(QUERIES.map((row) => [row.name, `_$${row.name}Public`]))]]),
  nativeServerIdentities: TABLE,
} as unknown as Partial<InterpretedClientTransportV1>;

interface MainOptions {
  readonly board?: string;
  /** Board's read statements. */
  readonly read?: string;
  /** A statement inserted above Board. */
  readonly above?: string;
}
const main = (opts: MainOptions = {}): Files => ({
  "app/server.ts":
    `import { GET } from "@solidjs/web/server-functions"; ` +
    `export const load = GET(async (key: string): Promise<string> => { "use server"; return "loaded:" + key; }); ` +
    `export const total = GET(async (): Promise<string> => { "use server"; return "3"; });`,
  [MAIN]:
    'import { query } from "@solidjs/router"; import { createMemo, createSignal, untrack } from "solid-js"; ' +
    'import { load, total } from "./server"; ' +
    'const tasks = query(load, "tasks"); const count = query(total, "count"); ' +
    "export const [show, setShow] = createSignal(true); " +
    (opts.above ?? "") +
    `function Board() { const label = "${opts.board ?? "one"}"; ${opts.read ?? 'tasks("k");'} return <p>{label}</p>; } ` +
    `export default function App() { return <div>{show() ? <Board /> : null}</div>; }`,
});

async function issued(files: Files, seq: number) {
  const project = await normalizeProjectModules(
    Object.entries(files).map(([path, source]) => ({ path, source })),
    vehicle,
  );
  const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
    sessionId: "application",
    walEpoch: "epoch",
    seq,
    projectId,
  });
  const prepared = prepareApplicationClient({
    project,
    defaults,
    ssr: false,
    entry: `${MAIN}#App`,
    transport: {
      declarations: [],
      recordNames: new Map(),
      fileRemaps: new Map(),
      authoredSiteRoster: roster,
      ...transport,
    } as InterpretedClientTransportV1,
    installedLibraryIdOf: () => libraryHash,
  });
  if (prepared === undefined) throw new Error("NF record absent");
  return { nf: project.files.find((row) => row.path === MAIN)!.nf, prepared };
}

/**
 * The census `occurrencePath` of each read of `name` in the module NF, in source order: a call
 * names its `Call`, an optional call its last chain segment, and a value-role read (`createMemo(q)`,
 * `createMemo?.(q)`) the `Ident` argument, as `native-router-query-census.ts` emits them.
 */
function readPathsOf(nf: NormNode, name: string): string[] {
  const paths: string[] = [];
  const named = (node: NormNode) => Ident.is(node) && Ident.name(node) === name;
  const walk = (node: NormNode, path: number[]): void => {
    if (node.kind === "Call" && named(childAt(node, 0))) paths.push(`root.${path.join(".")}`);
    if (node.kind === "Call" || node.kind === "ChainCall") {
      const first = node.kind === "Call" ? Call.argSlot(node, 0) : ChainCall.argSlot(node, 0);
      forEachChild(node, (child, index) => {
        if (index >= first && named(child)) paths.push(`root.${[...path, index].join(".")}`);
      });
    }
    if (node.kind === "OptionalChain" && named(childAt(node, 0))) {
      let segments = 0;
      forEachChild(node, () => (segments += 1));
      paths.push(`root.${[...path, segments - 1].join(".")}`);
    }
    forEachChild(node, (child, index) => walk(child, [...path, index]));
  };
  walk(nf, []);
  return paths;
}

/**
 * The release whose rows `rowsOf` builds: the census use-site id hashes inputs a release changes,
 * so a successor's read never shares its predecessor's id here either.
 */
let release = 0;

/** One read row per read of each named query in Board; the use-site id names release and path. */
function rowsOf(nf: NormNode, names: readonly string[], leaves: readonly string[] = [LEAF]) {
  return names
    .flatMap((name) =>
      readPathsOf(nf, name).map((occurrencePath): NfQueryReadRowV1 => ({
        queryUseSiteId: `use:${release}:${occurrencePath}`,
        occurrencePath,
        queryId: queryNamed(name).queryId,
        contract: queryNamed(name).contract,
        delivery: { settlement: "active-key", activeLeafRouteIds: leaves },
      })),
    )
    .sort((left, right) => (left.queryUseSiteId < right.queryUseSiteId ? -1 : 1));
}

/**
 * One read row per component read of the census the server derives for `files`: its use-site id
 * and occurrence path, with this file's identities of the query its binding names. The rows here
 * built by `rowsOf` must name the same positions.
 */
async function censusRowsOf(files: Files, nf: NormNode): Promise<readonly NfQueryReadRowV1[]> {
  const derived = await deriveProject(
    Object.entries(files).map(([path, source]) => ({ path, source })),
    {
      routing: undefined,
      artifactPins: { programId: "reads", activationId: "reads" },
      projectScope: "reads",
    },
  );
  const rows = derived.nativeSolidDataCompileWitness!.census.uses.map((use): NfQueryReadRowV1 => {
    const query = queryNamed(use.bindingId.slice(use.bindingId.lastIndexOf("#") + 1));
    return {
      queryUseSiteId: use.queryUseSiteId,
      occurrencePath: use.sourceUse.occurrencePath,
      queryId: query.queryId,
      contract: query.contract,
      delivery: { settlement: "active-key", activeLeafRouteIds: [LEAF] },
    };
  });
  const names = [...new Set(QUERIES.map((row) => row.name))];
  expect(rows.map((row) => row.occurrencePath).sort()).toEqual(
    rowsOf(nf, names)
      .map((row) => row.occurrencePath)
      .sort(),
  );
  return rows.sort((left, right) => (left.queryUseSiteId < right.queryUseSiteId ? -1 : 1));
}

/** The prepared record as a patch delivers it, with `reads` as the main unit's read rows. */
function delivered(prepared: PreparedNfRecord, reads: readonly NfQueryReadRowV1[]) {
  const record = decodeNfRecordV1(prepared.recordBytes, { verify: "issuer" }, prepared.recordParts);
  const units = new Map<NfUnitId, DecodedNfUnitV1>();
  const ids = new Map<string, NfUnitId>();
  for (const row of prepared.units.values()) {
    let decoded = decodeNfUnitV1(row.bytes, { verify: "issuer" });
    let id = row.id;
    if (decoded.unit.path === MAIN) {
      const bytes = encodeNfUnitV1({ ...decoded.unit, reads }, decoded.node);
      decoded = decodeNfUnitV1(bytes, { verify: "issuer" });
      id = nfUnitIdOf(bytes);
    }
    units.set(id, decoded);
    ids.set(decoded.unit.path, id);
  }
  const withReads = {
    ...record,
    units: record.units.map((row) => ({ ...row, unitId: ids.get(row.path)! })),
  };
  return { recordId: nfRecordIdOf(encodeNfRecordV1(withReads)), record: withReads, units };
}

function patchManifest(
  imageId: ReleaseImageId,
  predecessorImageId: ReleaseImageId,
  recordId: NfRecordId,
) {
  const sourceTarget = certifiedSourceTargetV1({
    revision: 1,
    head: { projectId, sessionId: "application", walEpoch: "epoch", seq: 1 },
    rosterId: `b3:${"9".repeat(32)}`,
    acceptedRevisionId: `apr2_b3:${"4".repeat(32)}`,
    acceptedTransitionId: `apt3_b3:${"5".repeat(32)}`,
    correspondenceId: `pci1_b3:${"7".repeat(32)}`,
  });
  return admitPatchManifest({
    imageId,
    compilerExecutionId: imageId,
    predecessorImageId,
    projectId,
    library: [{ url: clientModuleUrl(libraryHash), hash: libraryHash }],
    cold: { url: clientModuleUrl(imageId), hash: imageId },
    entry: `${MAIN}#App`,
    ecosystemTouched: [],
    removed: [],
    deltas: [],
    sourceTarget,
    interpreted: { record: { url: clientDataUrl(recordId), hash: recordId } },
    serverIdentities: TABLE,
    applicationPlan: currentClientApplicationPlanV1({
      revision: 1,
      sourceTarget,
      imageId,
      predecessorImageId,
      bindings: [],
      renames: [],
      disposals: [],
    }),
    signalPlan: emptyRuntimeSignalPlanV1(sourceTarget, imageId, predecessorImageId),
  });
}

const slotKeysOf = (successor: InterpretedSlotSuccessor) =>
  new Map<SlotId, string>([...successor.slots].map(([slot, row]) => [slot, row.key]));
const noPorts: InterpretedSlotPorts = Object.freeze({
  bindServerOperation: () => {
    throw new Error("unexpected operation binding");
  },
  bindManagedRouterAction: () => {
    throw new Error("unexpected Managed Router action binding");
  },
  bindNativeRouterQuery: () => {
    throw new Error("unexpected native query binding");
  },
});
const serverLibrary = {
  ...native,
  _$createGeneratedSolidServerReference: (
    id: string,
    _transport: string,
    invoke: (...args: unknown[]) => unknown,
  ) => Object.assign((...args: unknown[]) => invoke(...args), { id }),
};
/** Called on each public query call: a managed read calls it as it reads. */
let onQueryCall: (() => void) | undefined;
/** Answers a read's source fetch (`reference:argument`) in place of the fetch itself. */
let answerFetch: ((fetched: string) => Promise<string>) | undefined;
/** Receives each diagnostic the page reports (the patch loader's `report`). */
let onReport: ((diagnostic: LoaderDiagnostic) => void) | undefined;
/**
 * Router's `query`, reduced to what the managed read and its capture call and to Router's cache
 * rule: a cached entry serves a read while a tracked reader holds it, or for 5 s after its fetch.
 */
const library = {
  ...native,
  query: (source: (...args: unknown[]) => unknown, key: string) => {
    // Router's spelling: the name, then the JSON arguments.
    const keyFor = (...args: unknown[]) => `${key}${JSON.stringify(args)}`;
    return Object.assign(
      (...args: unknown[]) => {
        onQueryCall?.();
        const cacheKey = keyFor(...args);
        let cached = routerCache.get(cacheKey);
        if (cached === undefined) {
          const [track, write] = solid.createSignal(0, { ownedWrite: true });
          cached = {
            value: undefined,
            at: Number.NEGATIVE_INFINITY,
            readers: 0,
            track,
            bump: () => write((version) => version + 1),
          };
          routerCache.set(cacheKey, cached);
        }
        const fresh =
          cached.at !== Number.NEGATIVE_INFINITY &&
          (cached.readers > 0 || routerNow - cached.at < ROUTER_UNTRACKED_MS);
        if (!fresh && routerPayload.has(cacheKey)) {
          cached.value = routerPayload.get(cacheKey);
          cached.at = 0;
          routerPayload.delete(cacheKey);
          adoptedFromPayload?.(cacheKey);
        } else if (!fresh) {
          cached.value = source(...args);
          cached.at = routerNow;
        }
        if (solid.getObserver() !== null) {
          const held = cached;
          held.readers += 1;
          solid.onCleanup(() => {
            held.readers -= 1;
          });
          held.track();
        }
        return cached.value;
      },
      { key, keyFor },
    );
  },
};

const settle = async () => {
  for (let index = 0; index < 5; index += 1) {
    solid.flush();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  solid.flush();
};

type Store = ReturnType<typeof installClientExecution>;
/** Each active read's use-site id and arguments, or the capture's refusal. */
const view = (store: Store, leaf = LEAF) => {
  const capture = captureManagedQueryView(store, leaf);
  return capture.ok
    ? capture.entries
        .map(
          (entry) =>
            `${entry.queryUseSiteId}=${entry.snapshot.encodedArguments.split("\n").at(-1)}`,
        )
        .sort()
    : capture.reason;
};

interface Mounted {
  readonly store: Store;
  readonly host: HTMLElement;
  readonly rows: readonly NfQueryReadRowV1[];
  /** Each fetch a read's source made, as `reference:argument`. */
  readonly fetches: string[];
  /** The query source binder the cold open and every release bind through. */
  readonly sourceBinder: (binding: { readonly callableKey: string }) => unknown;
  /** The running release's record as delivered. */
  readonly saved: () => ReturnType<typeof delivered>;
  /**
   * Install `next` with `reads` as an in-place successor. `during` is the reveal's commit
   * participant: inside the reveal, before the graph transaction applies. `after` runs once the
   * commit returns, in the same task, where boot applies a release's table change.
   */
  readonly update: (
    next: Files,
    reads: (nf: NormNode) => readonly NfQueryReadRowV1[],
    during?: () => void,
    after?: () => void,
    /** The predecessor the release's correspondence names, when not the running record. */
    claimed?: string,
  ) => Promise<readonly NfQueryReadRowV1[]>;
  /** The execution's server identity cell. */
  readonly identities: ReturnType<typeof createServerIdentityCell>;
  readonly setShow: (value: boolean) => void;
}

const open: Array<() => void> = [];
/** The loader's `onRevealStart`: boot ends an open preview's transport there. */
let revealStart: (() => void) | undefined;
afterEach(() => {
  onQueryCall = undefined;
  answerFetch = undefined;
  onReport = undefined;
  revealStart = undefined;
  routerCache.clear();
  routerPayload.clear();
  routerNow = 0;
  revalidations.length = 0;
  resetRouterHydrationForTest();
  for (const close of open.splice(0)) close();
  resetUnavailableReadsForTest();
});

/** Set by `mountUnderRouter`: the App mounts as a real Router's route, and the module's reads use that Router's `query`. */
let realRouter = false;
async function mount(
  files: Files,
  reads: (nf: NormNode) => readonly NfQueryReadRowV1[] | Promise<readonly NfQueryReadRowV1[]>,
  /** The opened release's server-side value, as boot passes it; absent: unknown. */
  serverSide?: string,
): Promise<Mounted> {
  const first = await issued(files, 0);
  release = 0;
  const rows = await reads(first.nf);
  const identities = createServerIdentityCell(TABLE);
  const store = installClientExecution(undefined, {
    releaseImageId: imageA,
    identities,
    ...(serverSide === undefined ? {} : { serverSide }),
    invocation: {
      acceptServerReference: async () => {
        throw new Error("a query read calls its source through the native binder");
      },
      installSolidServerFunctionClient: () => () => {},
    },
  });
  const facet = store._$clientStore!;
  const fetches: string[] = [];
  const sourceBinder =
    (binding: { readonly callableKey: string }) =>
    async (...args: unknown[]) => {
      const fetched = `${referenceOf(binding.callableKey)}:${String(args[0])}`;
      fetches.push(fetched);
      return answerFetch === undefined ? fetched : answerFetch(fetched);
    };
  const cold = await installInterpreterInstance({
    kind: "application",
    ...delivered(first.prepared, rows),
    library: serverLibrary,
    importLibrary: async () => (realRouter ? { ...library, query: routerQuery } : library),
    store: facet,
    ref: store._$ref,
  });
  defineInterpretedSlots(
    cold.successor,
    store,
    interpretedSlotPorts(
      {
        ...noPorts,
        bindNativeRouterQuery: nativeRouterQueryBinderFor(
          store,
          sourceBinder as never,
        ) as InterpretedSlotPorts["bindNativeRouterQuery"],
      },
      TABLE,
    ),
  );
  const host = document.createElement("div");
  document.body.append(host);
  const App = () => store._$ref(`${MAIN}#App` as SlotId)({}) as Element;
  const RealRouter = realRouter
    ? createRouter({ history: memoryHistory(), routes: [{ path: "/", component: App }] })
    : undefined;
  const dispose = web.render(
    () => (RealRouter === undefined ? App() : (RealRouter({}) as Element)),
    host,
  );
  const loader = createPatchLoader({
    initialImageId: imageA,
    libraryReloadRequired: (manifest) =>
      manifest.library.map((ref) => ref.hash).join(",") !== libraryHash,
    report: (diagnostic) => onReport?.(diagnostic),
    initialSlotHashes: slotKeysOf(cold.successor),
    moduleBroker: {
      importServed: async () => {
        throw new Error("an interpreted-only release imports nothing");
      },
    },
    beginNativeRouterQueryBindings: (predecessor, successor, slots) =>
      beginNativeRouterQueryBindings(store, sourceBinder as never, predecessor, successor, slots),
    onRevealStart: () => revealStart?.(),
  });
  open.push(() => {
    loader.dispose();
    dispose();
    store.dispose();
    host.remove();
  });
  await settle();
  let previous = { prepared: first.prepared, delivered: delivered(first.prepared, rows) };
  let held = cold.units;
  let image = imageA;
  let images = 0;
  return {
    store,
    host,
    rows,
    fetches,
    sourceBinder,
    identities,
    saved: () => previous.delivered,
    setShow: (value) =>
      (interpretedGraphOf(facet).handle.read(MAIN, "setShow") as (value: boolean) => void)(value),
    update: async (next, nextReads, during, after, claimed) => {
      const issuedNext = await issued(next, 1);
      // Each release's image follows the last one's; the first is `imageB`.
      const nextImage =
        images++ === 0 ? imageB : asReleaseImageId(`b3:${images.toString(16).padStart(32, "c")}`);
      release += 1;
      const nextRows = nextReads(issuedNext.nf);
      const shipped = delivered(issuedNext.prepared, nextRows);
      const correspondence: InterpreterRecordCorrespondenceV1 = {
        previous: (claimed ?? previous.delivered.recordId) as typeof shipped.recordId,
        next: shipped.recordId,
        step: "accepted",
        breaks: [],
      };
      const successor = await installInterpreterInstance({
        kind: "application",
        recordId: shipped.recordId,
        record: shipped.record,
        units: new Map([...shipped.units].filter(([id]) => !held.has(id))),
        retained: held,
        library: serverLibrary,
        importLibrary: async () => library,
        store: facet,
        ref: store._$ref,
        correspondence,
      });
      const patched = await applyReservedPatch(
        loader,
        patchManifest(nextImage, image, shipped.recordId),
        successor.successor,
      );
      expect(patched.failed).toEqual([]);
      patched.commit(during === undefined ? undefined : { commit: during, abort: () => {} });
      after?.();
      await settle();
      previous = { prepared: issuedNext.prepared, delivered: shipped };
      held = successor.units;
      image = nextImage;
      return nextRows;
    },
  };
}

/** {@link mount} as a real Router's route. */
async function mountUnderRouter(files: Files): Promise<Mounted> {
  realRouter = true;
  try {
    const mounted = await mount(files, (nf) => rowsOf(nf, ["tasks"]));
    open.push(() => routerQuery.clear());
    return mounted;
  } finally {
    realRouter = false;
  }
}

const encodedNoArguments = () => {
  const encoded = encodeTransportTuple([]);
  if (!encoded.ok) throw new Error("empty arguments must encode");
  return encoded.encoded;
};

const site = (row: NfQueryReadRowV1, args: string) => `${row.queryUseSiteId}=${args}`;

/** Board labelled `board`, showing its read of `tasks("k")`. */
const reader = (board: string): Files => {
  const files = main({ board, read: 'const t = createMemo(() => tasks("k"));' });
  return {
    ...files,
    [MAIN]: files[MAIN]!.replace("<p>{label}</p>", "<p>{label}:{t()}</p>"),
  };
};

/** Board labelled `board`, showing its reads of `tasks(key)` for each of `keys`, in order. */
const readerOf = (board: string, keys: readonly string[]): Files => {
  const files = main({
    board,
    read: keys
      .map((key, index) => `const t${index} = createMemo(() => tasks("${key}"));`)
      .join(" "),
  });
  return {
    ...files,
    [MAIN]: files[MAIN]!.replace(
      "<p>{label}</p>",
      `<p>{label}${keys.map((_, index) => `:{t${index}()}`).join("")}</p>`,
    ),
  };
};

describe("an interpreted component's query reads", () => {
  it("binds two identical reads in one component apart, each under its own use site", async () => {
    const files = main({ read: 'tasks("k"); tasks("k");' });
    const r = await mount(files, (nf) => censusRowsOf(files, nf));
    expect(r.rows).toHaveLength(2);
    expect(r.rows[0]!.occurrencePath).not.toBe(r.rows[1]!.occurrencePath);
    expect(view(r.store)).toEqual(r.rows.map((row) => site(row, '["k"]')).sort());
    expect(managedQueryViewAnswersDirectly(r.store)).toBe(false);
  });

  // `createMemo` calls its computation with the previous value; a zero-parameter read drops it.
  for (const [shape, read] of [
    ["a call", "createMemo(count);"],
    ["an optional call", "createMemo?.(count);"],
  ] as const) {
    it(`binds a value-role read passed to ${shape}`, async () => {
      const files = main({ read });
      const r = await mount(files, (nf) => censusRowsOf(files, nf));
      expect(r.rows).toHaveLength(1);
      expect(view(r.store)).toEqual([site(r.rows[0]!, "[]")]);
      expect(managedQueryViewAnswersDirectly(r.store)).toBe(false);
    });
  }

  it("binds a read made in a computation the component run owns, once for the run", async () => {
    const r = await mount(
      main({ read: 'const t = createMemo(() => tasks("k")); untrack(t); untrack(t);' }),
      (nf) => rowsOf(nf, ["tasks"]),
    );
    expect(r.rows).toHaveLength(1);
    expect(view(r.store)).toEqual([site(r.rows[0]!, '["k"]')]);
  });

  it("binds an optional call `q?.(x)` by its last chain segment", async () => {
    const files = main({ read: 'tasks?.("k");' });
    const r = await mount(files, (nf) => censusRowsOf(files, nf));
    expect(r.rows).toHaveLength(1);
    expect(view(r.store)).toEqual([site(r.rows[0]!, '["k"]')]);
  });

  it("answers an action directly while a read without a row is mounted", async () => {
    // One of the two reads has a row; the other runs as a plain Router read.
    const r = await mount(main({ read: 'tasks("k"); tasks("j");' }), (nf) =>
      rowsOf(nf, ["tasks"]).slice(0, 1),
    );
    expect(view(r.store)).toEqual([site(r.rows[0]!, '["k"]')]);
    expect(managedQueryViewAnswersDirectly(r.store)).toBe(true);
    r.setShow(false);
    await settle();
    expect(managedQueryViewAnswersDirectly(r.store)).toBe(false);
    expect(view(r.store)).toEqual([]);
  });

  it("keeps exactly one active key across an in-place successor that re-runs the reader, and none after unmount", async () => {
    const r = await mount(main({ board: "one" }), (nf) => rowsOf(nf, ["tasks"]));
    expect(r.host.textContent).toBe("one");
    expect(view(r.store)).toEqual([site(r.rows[0]!, '["k"]')]);
    // Inside the reveal, before the graph applies; then as the re-run reader reads.
    let revealed: unknown;
    const reading: unknown[] = [];
    const next = await r.update(
      main({ board: "two" }),
      (nf) => rowsOf(nf, ["tasks"]),
      () => {
        revealed = view(r.store);
        onQueryCall = () => reading.push(view(r.store));
      },
    );
    onQueryCall = undefined;
    expect(next[0]!.queryUseSiteId).not.toBe(r.rows[0]!.queryUseSiteId);
    expect(r.host.textContent).toBe("two");
    expect(revealed).toEqual([site(r.rows[0]!, '["k"]')]);
    // When the successor run reads, the predecessor run's read has closed: never two keys.
    expect(reading).toEqual([[]]);
    expect(view(r.store)).toEqual([site(next[0]!, '["k"]')]);
    r.setShow(false);
    await settle();
    expect(view(r.store)).toEqual([]);
  });

  it("re-runs the reader when only its rows change, leaving no stale key", async () => {
    const r = await mount(main(), (nf) => rowsOf(nf, ["tasks"]));
    expect(view(r.store)).toEqual([site(r.rows[0]!, '["k"]')]);
    const next = await r.update(main(), (nf) => rowsOf(nf, ["tasks"], ["route-other"]));
    // The one live read now names only `route-other`: a capture on the old leaf refuses it, and
    // a stale read under the old delivery would have refused `route-other`.
    expect(view(r.store)).toBe("inactive-route-read");
    expect(view(r.store, "route-other")).toEqual([site(next[0]!, '["k"]')]);
  });

  it("re-binds a read whose statement moved above its component, with the successor's use site", async () => {
    const r = await mount(main(), (nf) => rowsOf(nf, ["tasks"]));
    const next = await r.update(main({ above: "const extra = 1; " }), (nf) =>
      rowsOf(nf, ["tasks"]),
    );
    expect(next[0]!.queryUseSiteId).not.toBe(r.rows[0]!.queryUseSiteId);
    expect(view(r.store)).toEqual([site(next[0]!, '["k"]')]);
  });

  it("settles the flight data of an action accepted inside the reveal into the re-run reader's parked entry", async () => {
    const r = await mount(main({ board: "one" }), (nf) => rowsOf(nf, ["tasks"]));
    const binding = Object.freeze({
      actionProjectionId: "action:save",
      declarationSiteId: "decl:save",
      callableKey: "key:save",
    });
    let answer!: () => void;
    const runtime = createAdmittedServerOperationRuntime(
      createInvocationTransportPort(
        async () => {
          throw new Error("declaration transport must not run");
        },
        async () => {
          const invocationId = "inv:save" as never;
          return {
            ok: true,
            invocationId,
            settlement: new Promise((resolve) => {
              answer = () => resolve({ status: "succeeded", invocationId, result: "saved" });
            }),
          } as never;
        },
      ),
      { identities: managedActionIdentities(binding, "ref:save") },
    );
    open.push(() => runtime.retire());
    // As boot's installation: capture the view at acceptance, settle its snapshots on success.
    let revealing = false;
    const accepted: Array<{ readonly revealing: boolean; readonly view: unknown }> = [];
    let captured: Extract<ReturnType<typeof captureManagedQueryView>, { ok: true }> | undefined;
    const offers: unknown[] = [];
    runtime.installManagedSingleFlight({
      answersDirectly: () => managedQueryViewAnswersDirectly(r.store),
      acceptInvocation: (input) => {
        const capture = captureManagedQueryView(r.store, LEAF);
        accepted.push({ revealing, view: view(r.store) });
        if (capture.ok) captured = capture;
        return input.accept();
      },
      settleSucceeded: (input) => {
        const settled = settleManagedQuerySingleFlight(r.store, {
          ledger: input.ledger,
          submissionId: input.submissionId,
          invocationId: input.invocationId,
          actionId: input.actionId,
          result: input.result,
          snapshots: captured!.entries.map((entry) => ({
            target: entry.snapshot.target,
            value: "flight:k",
          })),
          enqueueSettlement: input.enqueueSettlement,
        });
        offers.push(...settled.snapshots.map((offer) => offer.status));
        if (settled.status === "settled" || settled.status === "failed") return settled.record;
        if (settled.status === "awaiting-query")
          return input.ledger.pendingSettlement(input.submissionId, input.invocationId);
        throw new Error(`single-flight settlement refused: ${settled.status}`);
      },
    });
    runtime.installManagedDispatch(() => undefined);
    const save = action(runtime.bindManagedAction(binding), "save");
    const router = { navigatorFactory: () => undefined, submissions: [() => [], () => undefined] };
    const fetched = r.fetches.length;
    let pending: Promise<unknown> | undefined;
    const next = await r.update(
      main({ board: "two" }),
      (nf) => rowsOf(nf, ["tasks"]),
      () => {
        revealing = true;
        pending = save.apply({ r: router } as never, ["value"]) as Promise<unknown>;
        revealing = false;
      },
    );
    // Accepted inside the reveal, against the predecessor's read; answered after the commit.
    expect(accepted).toEqual([{ revealing: true, view: [site(r.rows[0]!, '["k"]')] }]);
    answer();
    await expect(pending).resolves.toBe("saved");
    // The entry the predecessor's read held stayed parked through the re-run and the successor's
    // read holds it, so the offer reaches a live entry (unparked it departs) and installs there.
    // The entry already consumed Router's answer, so the successor's read does not refetch it.
    expect(offers).toEqual(["installed"]);
    expect(r.fetches.length).toBe(fetched);
    expect(view(r.store)).toEqual([site(next[0]!, '["k"]')]);
  });

  it("re-runs a reader in place on its parked entry and Router entry, past Router's 5 s window, and reads the query once for the release", async () => {
    const r = await mount(reader("one"), (nf) => rowsOf(nf, ["tasks"]));
    expect(r.host.textContent).toBe("one:sr-load:k");
    expect(r.fetches).toEqual(["sr-load:k"]);
    // Router serves an entry no tracked reader holds for 5 s only.
    routerNow += 2 * ROUTER_UNTRACKED_MS;
    const next = await r.update(reader("two"), (nf) => rowsOf(nf, ["tasks"]));
    expect(r.host.textContent).toBe("two:sr-load:k");
    expect(view(r.store)).toEqual([site(next[0]!, '["k"]')]);
    // The query has no live binding to hear what the release changed, so it reads once after it.
    await settle();
    expect(r.fetches).toEqual(["sr-load:k", "sr-load:k"]);
    const warm = r.host.textContent;

    // Warm = cold: a fresh mount of the same release reads the key and shows the same text.
    for (const close of open.splice(0)) close();
    routerCache.clear();
    const cold = await mount(reader("two"), (nf) => rowsOf(nf, ["tasks"]));
    expect(cold.fetches).toEqual(["sr-load:k"]);
    expect(cold.host.textContent).toBe(warm);
  });

  it("reads once after a release that re-runs no reader, and shows the answer", async () => {
    const r = await mount(reader("one"), (nf) => rowsOf(nf, ["tasks"]));
    expect(r.host.textContent).toBe("one:sr-load:k");
    // The successor's server admits another row; the release changes no component.
    answerFetch = async (fetched) => `rows-2:${fetched}`;
    await r.update(
      reader("one"),
      (nf) => rowsOf(nf, ["tasks"]),
      () => revalidateChangedNativeQuerySources(r.store, TABLE, TABLE),
    );
    await settle();
    expect(r.fetches).toEqual(["sr-load:k", "sr-load:k"]);
    expect(r.host.textContent).toBe("one:rows-2:sr-load:k");
  });

  // The successor's render waits on a read with no value, so the reveal stays held while the re-run
  // reader of another key refetches inside its own run; that refetch's answer lands while the
  // reveal is still held, and must reach the page once it commits.
  it("repaints the answer of a re-run reader's own refetch that lands while the reveal waits on another read", async () => {
    const r = await mount(readerOf("one", ["k"]), (nf) => rowsOf(nf, ["tasks"]));
    expect(r.host.textContent).toBe("one:sr-load:k");
    routerNow += 2 * ROUTER_UNTRACKED_MS;
    let resolveZ!: (value: string) => void;
    answerFetch = (fetched) =>
      fetched.endsWith(":z")
        ? new Promise((resolve) => {
            resolveZ = resolve;
          })
        : Promise.resolve(`new:${fetched}`);
    const updating = r.update(readerOf("two", ["k", "z"]), (nf) => rowsOf(nf, ["tasks"]));
    await vi.waitFor(() => expect(r.fetches).toContain("sr-load:z"));
    await settle();
    resolveZ("z-answer");
    await updating;
    await settle();
    expect(r.host.textContent).toBe("two:new:sr-load:k:z-answer");
  });

  // A re-run reader takes a parked entry only for the arguments it reads: one whose arguments moved,
  // by its own state or by the edit that re-runs it, reads the new key and shows its answer.
  it("reads the new key of a reader whose arguments change, by a signal and by an in-place update", async () => {
    const files = main({
      board: "one",
      above: 'export const [key, setKey] = createSignal("k"); ',
      read: "const t = createMemo(() => tasks(key()));",
    });
    const r = await mount(
      { ...files, [MAIN]: files[MAIN]!.replace("<p>{label}</p>", "<p>{label}:{t()}</p>") },
      (nf) => rowsOf(nf, ["tasks"]),
    );
    expect(r.host.textContent).toBe("one:sr-load:k");
    routerNow += 2 * ROUTER_UNTRACKED_MS;
    (interpretedGraphOf(r.store._$clientStore!).handle.read(MAIN, "setKey") as (v: string) => void)(
      "z",
    );
    await settle();
    expect(r.fetches).toEqual(["sr-load:k", "sr-load:z"]);
    expect(r.host.textContent).toBe("one:sr-load:z");
    expect(view(r.store)).toEqual([site(r.rows[0]!, '["z"]')]);

    routerNow += 2 * ROUTER_UNTRACKED_MS;
    const next = await r.update(readerOf("two", ["j"]), (nf) => rowsOf(nf, ["tasks"]));
    await settle();
    expect(r.fetches).toEqual(["sr-load:k", "sr-load:z", "sr-load:j"]);
    expect(r.host.textContent).toBe("two:sr-load:j");
    expect(view(r.store)).toEqual([site(next[0]!, '["j"]')]);
  });

  // A switch reads each key a reader holds and marks the rest stale, so a reader mounted after it
  // reads afresh rather than take Router's pre-switch answer within its 5 s window.
  it("reads after a switch a key no reader held during it once a reader mounts", async () => {
    const r = await mount(readerOf("one", ["k"]), (nf) => rowsOf(nf, ["tasks"]));
    expect(r.fetches).toEqual(["sr-load:k"]);
    r.setShow(false);
    await settle();
    answerFetch = async (fetched) => `after:${fetched}`;
    beginManagedQuerySubscriberReplacement(r.store, [])();
    await settle();
    // No reader held `k`, so the switch sent no read.
    expect(r.fetches).toEqual(["sr-load:k"]);
    r.setShow(true);
    await settle();
    expect(r.fetches).toEqual(["sr-load:k", "sr-load:k"]);
    expect(r.host.textContent).toBe("one:after:sr-load:k");
  });

  // A switch's read that the wait's 10 s bound sent under the page's old release is refused by the
  // host: the page keeps showing the value it had, and the next switch reads it.
  it("keeps the shown value when a switch's read of a query without live refresh is refused", async () => {
    const r = await mount(readerOf("one", ["k"]), (nf) => rowsOf(nf, ["tasks"]));
    expect(r.host.textContent).toBe("one:sr-load:k");
    answerFetch = async () => {
      throw new Error("KST_IMAGE_TRANSITION_PENDING: successor pending");
    };
    beginManagedQuerySubscriberReplacement(r.store, [])();
    await settle();
    expect(r.fetches).toEqual(["sr-load:k", "sr-load:k"]);
    expect(r.host.textContent).toBe("one:sr-load:k");
    answerFetch = async (fetched) => `next:${fetched}`;
    beginManagedQuerySubscriberReplacement(r.store, [])();
    await settle();
    expect(r.host.textContent).toBe("one:next:sr-load:k");
  });

  // Boot makes a release's table current before the reveal and applies its change once the commit
  // returns (`after`); a key the reveal reads first goes out under the release's table.
  it("does not read again after a release a key the reveal read under the release's table", async () => {
    const r = await mount(readerOf("one", ["k"]), (nf) => rowsOf(nf, ["tasks"]));
    expect(r.fetches).toEqual(["sr-load:k"]);
    const releaseTable = tableWith("sr-load");
    await r.update(
      readerOf("two", ["k", "j"]),
      (nf) => rowsOf(nf, ["tasks"]),
      () => r.identities.replace(releaseTable),
      () => revalidateChangedNativeQuerySources(r.store, TABLE, releaseTable),
    );
    await settle();
    // `j`'s first read is the switch's read of it; `k`, read under the saved table, reads once.
    expect([...r.fetches].sort()).toEqual(["sr-load:j", "sr-load:k", "sr-load:k"]);
    expect(r.host.textContent).toBe("two:sr-load:k:sr-load:j");
  });

  it("reads again a re-run reader's key whose source reference changed", async () => {
    const r = await mount(reader("one"), (nf) => rowsOf(nf, ["tasks"]));
    expect(r.host.textContent).toBe("one:sr-load:k");
    routerNow += 2 * ROUTER_UNTRACKED_MS;
    // The release's table moves `load`'s reference id; the page applies it as boot does, once
    // the reveal commits.
    answerFetch = async (fetched) => `edited:${fetched}`;
    await r.update(
      reader("two"),
      (nf) => rowsOf(nf, ["tasks"]),
      () => {
        r.identities.replace(EDITED_TABLE);
        revalidateChangedNativeQuerySources(r.store, TABLE, EDITED_TABLE);
      },
    );
    await settle();
    expect(r.fetches).toEqual(["sr-load:k", "sr-load:k"]);
    expect(r.host.textContent).toBe("two:edited:sr-load:k");
  });

  // Another query whose name starts with `tasks` is a different query: a release that moves only
  // `tasks`' reference leaves its cached answer alone.
  it("leaves alone a query whose name only starts with the changed query's name", async () => {
    const r = await mount(reader("one"), (nf) => rowsOf(nf, ["tasks"]));
    const archived: string[] = [];
    const archive = library.query(async (key: unknown) => {
      archived.push(String(key));
      return `archive:${String(key)}`;
    }, "tasksArchive");
    await expect(archive("k")).resolves.toBe("archive:k");
    await r.update(
      reader("two"),
      (nf) => rowsOf(nf, ["tasks"]),
      () => {
        r.identities.replace(EDITED_TABLE);
        revalidateChangedNativeQuerySources(r.store, TABLE, EDITED_TABLE);
      },
    );
    await settle();
    expect(r.fetches).toEqual(["sr-load:k", "sr-load:k"]);
    expect(revalidations).toEqual([["tasks[", "tasks~karst~"]]);
    await expect(archive("k")).resolves.toBe("archive:k");
    expect(archived).toEqual(["k"]);
  });

  // The host admits a live read's `x-karst-query-key` only when it equals the key it derives from
  // the decoded arguments by `createTransportQuery`. Router's plain JSON key spells a `Date` as its
  // ISO text, so an interpreted query keyed that way was refused for a date filter (now the system
  // KST_QUERY_HOST_AUTHORITY_FAILED `query-producer-missing`).
  it("keys a read by the transport key rule the host admits: a Date apart from its ISO text", async () => {
    const files = main();
    const r = await mount(
      { ...files, [MAIN]: files[MAIN]!.replace("const tasks =", "export const tasks =") },
      (nf) => rowsOf(nf, ["tasks"]),
    );
    const tasks = interpretedGraphOf(r.store._$clientStore!).handle.read(MAIN, "tasks") as {
      readonly keyFor: (...args: unknown[]) => string;
    };
    const rule = createTransportQuery(
      library.query as never,
      (..._args: readonly unknown[]) => undefined,
      "tasks",
    );
    const day = new Date(0);
    expect(tasks.keyFor(day)).toBe(rule.keyFor(day));
    expect(tasks.keyFor(day)).not.toBe(tasks.keyFor(day.toISOString()));
    expect(tasks.keyFor({ and: [{ due: { less_than: day } }] })).toMatch(/^tasks~karst~/u);
    expect(tasks.keyFor("k")).toBe('tasks["k"]');
  });
});

/** Board showing `tasks(arg())`, where `arg` (first `z`) is module state a test sets. */
const argReader = (board: string): Files => {
  const files = main({
    board,
    above: 'export const [arg, setArg] = createSignal("z"); ',
    read: "const t0 = createMemo(() => tasks(arg()));",
  });
  return { ...files, [MAIN]: files[MAIN]!.replace("<p>{label}</p>", "<p>{label}:{t0()}</p>") };
};
const setArgOf = (r: Mounted) => (value: string) =>
  (interpretedGraphOf(r.store._$clientStore!).handle.read(MAIN, "setArg") as (v: string) => void)(
    value,
  );

// Router serves an entry no reader holds for 5 s after its fetch. A switch marks stale every key
// Router may still serve that it did not read under the current table, a key a reader released
// too, even when it read another key of the same query.
describe("a switch's read of a key no reader holds", () => {
  it("does not serve after a switch a released key's answer from before it, when the switch read another key of the query", async () => {
    const r = await mount(argReader("one"), (nf) => rowsOf(nf, ["tasks"]));
    const setArg = setArgOf(r);
    expect(r.host.textContent).toBe("one:sr-load:z");
    setArg("k");
    await settle();
    expect(r.host.textContent).toBe("one:sr-load:k");
    // During the switch the reader moves to `j`, read under the current table.
    const finish = beginManagedQuerySubscriberReplacement(r.store, []);
    answerFetch = async (fetched) => `after:${fetched}`;
    setArg("j");
    await settle();
    expect(r.host.textContent).toBe("one:after:sr-load:j");
    finish();
    await settle();
    setArg("z");
    await settle();
    expect(r.fetches).toEqual(["sr-load:z", "sr-load:k", "sr-load:j", "sr-load:z"]);
    expect(r.host.textContent).toBe("one:after:sr-load:z");
  });

  it("marks a released key stale at the next switch only", async () => {
    const r = await mount(argReader("one"), (nf) => rowsOf(nf, ["tasks"]));
    const setArg = setArgOf(r);
    setArg("k");
    await settle();
    beginManagedQuerySubscriberReplacement(r.store, [])();
    await settle();
    expect(revalidations).toEqual([['tasks["z"]', 'tasks["k"]']]);
    // The held key reads again; the released one stays stale until a reader fetches it.
    beginManagedQuerySubscriberReplacement(r.store, [])();
    await settle();
    expect(revalidations).toEqual([['tasks["z"]', 'tasks["k"]'], ['tasks["k"]']]);
    expect(r.fetches).toEqual(["sr-load:z", "sr-load:k", "sr-load:k", "sr-load:k"]);
  });

  // Router adopts a server-rendered value with no fetch, and a read in a component's body (no
  // observer) holds nothing: the read itself keeps the key.
  it("marks stale at a switch an entry a read took with no fetch, for a reader that mounts after it", async () => {
    const [track, write] = solid.createSignal(0, { ownedWrite: true });
    routerCache.set('tasks["k"]', {
      value: "hydrated:k",
      at: routerNow,
      readers: 0,
      track,
      bump: () => write((version) => version + 1),
    });
    const r = await mount(main({ board: "one" }), (nf) => rowsOf(nf, ["tasks"]));
    expect(r.fetches).toEqual([]);
    r.setShow(false);
    await settle();
    beginManagedQuerySubscriberReplacement(r.store, [])();
    await settle();
    r.setShow(true);
    await settle();
    expect(r.fetches).toEqual(["sr-load:k"]);
  });

  // A read with no read row goes to Router without the capture: the entry it takes from the
  // document's hydration payload is no kept key, so the first switch after the hydration reads
  // every query whole.
  it("shows the successor's answer after a switch to a read the capture never sees that took a hydrated entry", async () => {
    const [track, write] = solid.createSignal(0, { ownedWrite: true });
    routerCache.set('tasks["k"]', {
      value: "hydrated:k",
      at: routerNow,
      readers: 0,
      track,
      bump: () => write((version) => version + 1),
    });
    // As the hydration session does when native hydration starts.
    noteRouterHydration();
    const r = await mount(reader("one"), () => [], "side-1");
    expect(r.host.textContent).toBe("one:hydrated:k");
    expect(r.fetches).toEqual([]);
    // Past Router's 5 s window: the entry serves on because its reader holds it.
    routerNow += 2 * ROUTER_UNTRACKED_MS;
    answerFetch = async (fetched) => `after:${fetched}`;
    setManagedQueryServerSide(r.store, "side-2");
    beginManagedQuerySubscriberReplacement(r.store, [])();
    await settle();
    expect(r.host.textContent).toBe("one:after:sr-load:k");
    expect(r.fetches).toEqual(["sr-load:k"]);
    expect(revalidations).toEqual([["count[", "count~karst~", "tasks[", "tasks~karst~"]]);
    // The fetch keeps its key: the next switch reads it by its key.
    setManagedQueryServerSide(r.store, "side-3");
    beginManagedQuerySubscriberReplacement(r.store, [])();
    await settle();
    expect(revalidations.at(-1)).toEqual(['tasks["k"]']);
  });

  /** Router's entry for `tasks["k"]` as the document's hydration payload seeds it. */
  const seedHydratedTask = () => {
    const [track, write] = solid.createSignal(0, { ownedWrite: true });
    routerCache.set('tasks["k"]', {
      value: "hydrated:k",
      at: routerNow,
      readers: 0,
      track,
      bump: () => write((version) => version + 1),
    });
    noteRouterHydration();
  };

  // A fetched key is kept, a hydrated one beside it of the same query is not: reading only the
  // kept keys would leave the hydrated answer.
  it("reads whole at the first switch after hydration a query with a kept key beside a hydrated one", async () => {
    seedHydratedTask();
    const r = await mount(readerOf("one", ["k", "j"]), () => [], "side-1");
    expect(r.host.textContent).toBe("one:hydrated:k:sr-load:j");
    expect(r.fetches).toEqual(["sr-load:j"]);
    routerNow += 2 * ROUTER_UNTRACKED_MS;
    answerFetch = async (fetched) => `after:${fetched}`;
    setManagedQueryServerSide(r.store, "side-2");
    beginManagedQuerySubscriberReplacement(r.store, [])();
    await settle();
    expect(r.host.textContent).toBe("one:after:sr-load:k:after:sr-load:j");
    expect(revalidations).toEqual([["count[", "count~karst~", "tasks[", "tasks~karst~"]]);
  });

  // A switch whose server side equals the one the answers were read under reads nothing, so the
  // hydrated entry still stands: the whole read waits for the first switch that reads.
  it("keeps the whole read after hydration for the first switch that reads, past an equal-value switch", async () => {
    seedHydratedTask();
    const r = await mount(reader("one"), () => [], "side-1");
    expect(r.host.textContent).toBe("one:hydrated:k");
    routerNow += 2 * ROUTER_UNTRACKED_MS;
    beginManagedQuerySubscriberReplacement(r.store, [])();
    await settle();
    expect(revalidations).toEqual([]);
    answerFetch = async (fetched) => `after:${fetched}`;
    setManagedQueryServerSide(r.store, "side-2");
    beginManagedQuerySubscriberReplacement(r.store, [])();
    await settle();
    expect(r.host.textContent).toBe("one:after:sr-load:k");
    expect(revalidations).toEqual([["count[", "count~karst~", "tasks[", "tasks~karst~"]]);
  });

  // Router keeps a payload entry until a read takes it: one taken after the hydrated whole read is
  // the answer from before that switch. Its key reads once, in the read of a switch pending as it
  // is taken, or on its own when that switch keeps the server side and so reads nothing.
  it.each([
    ["moves", "side-3", [['tasks["z"]', 'tasks["k"]']]],
    ["keeps", "side-2", [['tasks["k"]']]],
  ] as const)(
    "reads once a payload entry taken after the hydrated read, with a pending switch that %s the server side",
    async (_moves, side, read) => {
      noteRouterHydration();
      routerPayload.set('tasks["k"]', "hydrated:k");
      const r = await mount(argReader("one"), () => [], "side-1");
      const setArg = setArgOf(r);
      answerFetch = async (fetched) => `after:${fetched}`;
      routerNow += 2 * ROUTER_UNTRACKED_MS;
      setManagedQueryServerSide(r.store, "side-2");
      beginManagedQuerySubscriberReplacement(r.store, [])();
      await settle();
      expect(r.host.textContent).toBe("one:after:sr-load:z");
      revalidations.length = 0;
      routerNow += 2 * ROUTER_UNTRACKED_MS;
      setManagedQueryServerSide(r.store, side);
      beginManagedQuerySubscriberReplacement(r.store, [])();
      setArg("k");
      solid.flush();
      expect(r.host.textContent).toBe("one:hydrated:k");
      await settle();
      expect(r.host.textContent).toBe("one:after:sr-load:k");
      expect(revalidations).toEqual(read);
      // The switch read took the key over: the next key taken reads alone.
      routerPayload.set('tasks["j"]', "hydrated:j");
      setArg("j");
      solid.flush();
      await settle();
      expect(r.host.textContent).toBe("one:after:sr-load:j");
      expect(revalidations.at(-1)).toEqual(['tasks["j"]']);
    },
  );

  // A page that sees no switch keeps a key per term a search box reads; past 256 a query keeps
  // only its held keys, and the next switch reads every key of it.
  it("reads the whole query at the next switch once its kept keys pass the bound, a released one too", async () => {
    const r = await mount(argReader("one"), (nf) => rowsOf(nf, ["tasks"]));
    const setArg = setArgOf(r);
    for (let index = 0; index < 256; index += 1) {
      setArg(`a${index}`);
      solid.flush();
    }
    await settle();
    expect(r.fetches).toHaveLength(257);
    answerFetch = async (fetched) => `after:${fetched}`;
    beginManagedQuerySubscriberReplacement(r.store, [])();
    await settle();
    expect(revalidations).toEqual([["tasks[", "tasks~karst~"]]);
    // `z`, released before the bound was passed, reads afresh.
    setArg("z");
    await settle();
    expect(r.fetches.at(-1)).toBe("sr-load:z");
    expect(r.host.textContent).toBe("one:after:sr-load:z");
    // The next switch reads by key again.
    beginManagedQuerySubscriberReplacement(r.store, [])();
    await settle();
    expect(revalidations.at(-1)).toEqual(['tasks["a255"]', 'tasks["z"]']);
  });
});

// A public query read the capture never sees: a compiled child given the query as a prop calls it
// natively. With no `X-Revalidate` selection (the host's default), Router's flight consumer treats
// the answer as a mutation, so it marks every cached key stale and revalidates each one the flight
// data did not seed: the read refreshes without a managed binding.
describe("a query read outside the managed capture", () => {
  it("refreshes after a single-flight answer with Router's default selection", async () => {
    const fetched: string[] = [];
    const plain = routerQuery(async (key: string) => {
      fetched.push(key);
      return `plain:${key}:${fetched.length}`;
    }, "plain");
    const adapter = createSolidSingleFlightAdapter();
    const transport = createHttpInvocationTransport({
      fetch: async () =>
        new Response(JSON.stringify({ value: true, data: { "managed[]": ["fresh"] } }), {
          headers: {
            [SINGLE_FLIGHT_HEADER]: "true",
            "x-server-function-format": "8",
            "x-karst-invocation-id": "inv:outside",
          },
        }),
    });
    const uninstall = transport.installSolidServerFunctionClient!({
      prepareRequest: adapter.prepareRequest,
      responseHandler: adapter.responseHandler,
    });
    // The Router subscribes as the flight consumer at mount.
    const Router = createRouter({
      history: memoryHistory(),
      routes: [
        {
          path: "/",
          component: () => {
            solid.createEffect(
              () => plain("k"),
              () => undefined,
            );
            return document.createTextNode("home");
          },
        },
      ],
    });
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(() => Router({}), host);
    open.push(() => {
      dispose();
      uninstall();
      host.remove();
    });
    await settle();
    expect(host.textContent).toBe("home");
    expect(fetched).toEqual(["k"]);
    // The action's captured view holds one managed read; the plain read is not in it.
    const target = Object.freeze({}) as never;
    const accepted = await adapter.captureAcceptance({
      manifest: {
        actionId: "save",
        transportId: "reference:save",
        activeView: {
          leafRouteId: LEAF,
          capture: () => ({
            ok: true,
            matches: [{ routeId: LEAF, params: {} }],
            entries: [
              {
                settlement: "active-key" as const,
                queryUseSiteId: "use:managed",
                queryId: "query:managed",
                queryVersion: "v1",
                publicQuery: Object.assign(() => undefined, {
                  key: "managed[]",
                  keyFor: () => "managed[]",
                }),
                snapshot: {
                  target,
                  versionId: queryVersionId("v1"),
                  arguments: [],
                  encodedArguments: encodedNoArguments(),
                },
              },
            ],
          }),
        },
      },
      submissionId: "submission:outside" as never,
      accept: () =>
        transport.acceptServerReference!({
          serverReferenceId: "reference:save",
          args: [],
          signal: new AbortController().signal,
        }),
    });
    if (!accepted.ok) throw new Error("the action was refused");
    await expect(accepted.settlement).resolves.toMatchObject({ status: "succeeded" });
    await settle();
    expect(fetched).toEqual(["k", "k"]);
  });

  // An action's answer fills Router's cache for a managed query (`query.set`): no fetch, no reader.
  // Router serves that entry for 5 s, so a switch must mark it stale as it does a fetched one.
  it("does not serve a single-flight answer's entry unchanged after a switch to a reader that mounts after it", async () => {
    const client = installClientExecution(undefined, {
      releaseImageId: imageA,
      identities: createServerIdentityCell(TABLE),
    });
    const fetched: string[] = [];
    const bind = nativeRouterQueryBinderFor(client, () => async (key: unknown) => {
      fetched.push(String(key));
      return `read:${String(key)}`;
    });
    const row = queryNamed("tasks");
    let source!: (key: string) => unknown;
    const tasks = routerQuery((key: string) => source(key), row.name);
    source = bind({
      ownerSlot: `${MAIN}#<module-scope>`,
      querySiteId: row.querySiteId,
      queryId: row.queryId,
      sourceCallableKey: keyOf(row.reference),
      routerKey: row.name,
      ...row.contract,
    } as never)(tasks as never) as (key: string) => unknown;
    const adapter = createSolidSingleFlightAdapter();
    const transport = createHttpInvocationTransport({
      fetch: async () =>
        new Response(JSON.stringify({ value: true, data: { [tasks.keyFor("x")]: "flight:x" } }), {
          headers: {
            [SINGLE_FLIGHT_HEADER]: "true",
            "x-server-function-format": "8",
            "x-karst-invocation-id": "inv:fill",
          },
        }),
    });
    const uninstall = transport.installSolidServerFunctionClient!({
      prepareRequest: adapter.prepareRequest,
      responseHandler: adapter.responseHandler,
    });
    // The Router subscribes as the flight consumer at mount.
    const Router = createRouter({
      history: memoryHistory(),
      routes: [{ path: "/", component: () => document.createTextNode("home") }],
    });
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(() => Router({}), host);
    open.push(() => {
      dispose();
      uninstall();
      host.remove();
      client.dispose();
      routerQuery.clear();
    });
    await settle();
    const accepted = await adapter.captureAcceptance({
      manifest: {
        actionId: "save",
        transportId: "reference:save",
        activeView: {
          leafRouteId: LEAF,
          capture: () => ({
            ok: true,
            matches: [{ routeId: LEAF, params: {} }],
            entries: [
              {
                settlement: "active-key" as const,
                queryUseSiteId: "use:tasks",
                queryId: row.queryId,
                queryVersion: "v1",
                publicQuery: tasks as never,
                snapshot: {
                  target: Object.freeze({}) as never,
                  versionId: queryVersionId("v1"),
                  arguments: ["x"],
                  encodedArguments: encodeTransportTuple(["x"]).ok
                    ? (encodeTransportTuple(["x"]) as { encoded: string }).encoded
                    : "",
                },
              },
            ],
          }),
        },
      },
      submissionId: "submission:fill" as never,
      accept: () =>
        transport.acceptServerReference!({
          serverReferenceId: "reference:save",
          args: [],
          signal: new AbortController().signal,
        }),
    });
    if (!accepted.ok) throw new Error("the action was refused");
    await expect(accepted.settlement).resolves.toMatchObject({ status: "succeeded" });
    await settle();
    expect(fetched).toEqual([]);
    beginManagedQuerySubscriberReplacement(client, [])();
    await settle();
    await expect(tasks("x")).resolves.toBe("read:x");
    expect(fetched).toEqual(["x"]);
  });
});

// An agent preview of a candidate whose module declares a query the saved one lacks: the
// candidate's unit builds its cells through the preview's transport, as a release's slot does.
describe("an agent preview's native query", () => {
  const server =
    `import { GET } from "@solidjs/web/server-functions"; ` +
    `export const load = GET(async (key: string): Promise<string> => { "use server"; return "loaded:" + key; }); ` +
    `export const total = GET(async (): Promise<string> => { "use server"; return "3"; });`;
  const savedFiles: Files = {
    "app/server.ts": server,
    [MAIN]:
      'import { query } from "@solidjs/router"; import { load } from "./server"; ' +
      'const tasks = query(load, "tasks"); ' +
      'function Board() { tasks("k"); return <p>saved</p>; } ' +
      "export default function App() { return <div><Board /></div>; }",
  };
  const candidateFiles: Files = {
    "app/server.ts": server,
    [MAIN]:
      'import { query } from "@solidjs/router"; import { load, total } from "./server"; ' +
      'const tasks = query(load, "tasks"); const count = query(total, "count"); ' +
      'function Board() { tasks("k"); count(); return <p>candidate</p>; } ' +
      "export default function App() { return <div><Board /></div>; }",
  };
  const noRows = () => [];

  /** The candidate as a preview successor over `m`'s running release, opening its transport through `opened`. */
  async function previewing(m: Mounted, epoch: string, opened: PreviewTransport[]) {
    const candidate = delivered((await issued(candidateFiles, 1)).prepared, []);
    const saved = m.saved();
    return previewInterpretedCandidate({
      store: m.store._$clientStore!,
      epoch,
      recordId: candidate.recordId,
      record: candidate.record,
      units: new Map([...candidate.units.values()].map((unit) => [unit.unit.path, unit])),
      correspondence: {
        previous: saved.recordId,
        next: candidate.recordId,
        step: "candidate",
        breaks: [],
      },
      bindTransport: (slots) => {
        expect([...slots]).toEqual([`${MAIN}#<module-scope>`]);
        const transport = previewTransportBinder(
          m.store,
          {
            bind: () => {
              throw new Error("unexpected operation binding");
            },
            bindQuery: m.sourceBinder as never,
            beginManagedActionBindings: () => ({
              bind: () => {
                throw new Error("unexpected Managed Router action binding");
              },
              commit: () => undefined,
              abort: () => undefined,
            }),
          },
          TABLE,
          slots,
        );
        opened.push(transport);
        return transport;
      },
    });
  }

  it("correlates through the preview's transport; every end releases it, and a release after the preview binds its own", async () => {
    const m = await mount(savedFiles, noRows);
    const facet = m.store._$clientStore!;
    expect(m.host.textContent).toBe("saved");
    expect(m.fetches).toEqual(["sr-load:k"]);
    const opened: PreviewTransport[] = [];

    expect(await previewing(m, "e1", opened)).toBe(true);
    await settle();
    expect(m.host.textContent).toBe("candidate");
    // The new query reaches its source through the preview's correlation; the rebuilt unit's
    // `tasks` is a new Router query too, as a release's rebuilt unit has, over Router's cached
    // entry of its key.
    expect(m.fetches).toEqual(["sr-load:k", "sr-count:undefined"]);

    // A later preview replaces the first after ending its transport; a revert ends its own.
    expect(await previewing(m, "e2", opened)).toBe(true);
    await settle();
    expect(m.host.textContent).toBe("candidate");
    revertClientPreview(facet);
    await settle();
    expect(m.host.textContent).toBe("saved");
    expect(opened).toHaveLength(2);
    // The saved query's correlation is current again: its source answers a new key.
    const read = (name: string) =>
      interpretedGraphOf(facet).handle.read(MAIN, name) as (...args: unknown[]) => unknown;
    m.fetches.length = 0;
    void read("tasks")("k2");
    await settle();
    expect(m.fetches).toEqual(["sr-load:k2"]);

    // A release of the candidate while a preview runs: its reveal ends the preview's transport
    // (as boot's `onRevealStart` does), its bindings begin from the saved ones, and its own
    // correlations serve the page.
    expect(await previewing(m, "e3", opened)).toBe(true);
    await settle();
    revealStart = () => opened.at(-1)!.abort();
    m.fetches.length = 0;
    await m.update(candidateFiles, noRows);
    expect(m.host.textContent).toBe("candidate");
    // Plain Router reads of keys the preview's runs read within Router's 5 s window.
    expect(m.fetches).toEqual([]);
    revertClientPreview(facet);
    await settle();
    expect(m.host.textContent).toBe("candidate");
    void read("count")("x");
    await settle();
    expect(m.fetches).toEqual(["sr-count:x"]);
  });

  it("dispatches a Managed Router action the preview binds only while its bindings are committed", async () => {
    const m = await mount(savedFiles, noRows);
    const binding = Object.freeze({
      actionProjectionId: "action:save",
      declarationSiteId: "decl:save",
      callableKey: "key:save",
    });
    const sent: string[] = [];
    const table = managedActionIdentities(binding, "ref:save");
    const runtime = createAdmittedServerOperationRuntime(
      createInvocationTransportPort(
        async () => {
          throw new Error("declaration transport must not run");
        },
        async (request) => {
          sent.push(request.serverReferenceId);
          const invocationId = `inv:${sent.length}` as never;
          return {
            ok: true,
            invocationId,
            settlement: Promise.resolve({ status: "succeeded", invocationId, result: "saved" }),
          } as never;
        },
      ),
      { identities: table },
    );
    open.push(() => runtime.retire());
    const slot = `${MAIN}#<module-scope>` as SlotId;
    const transport = previewTransportBinder(m.store, runtime, table, new Set([slot]));
    const save = transport.portsFor(slot).bindManagedRouterAction({
      actionProjectionId: binding.actionProjectionId,
      declarationSiteId: binding.declarationSiteId,
      serverReferenceId: "ref:save",
    });
    const outcome = (call: Promise<unknown>) =>
      call.then(
        (value) => `ok:${String(value)}`,
        (error: { code?: string }) => `refused:${error.code}`,
      );
    // Staged, not current: the preview's update has not begun.
    expect(await outcome(save("a"))).toBe("refused:KST_SERVER_TRANSPORT_UNAVAILABLE");
    transport.commit();
    expect(await outcome(save("b"))).toBe("ok:saved");
    transport.abort();
    expect(await outcome(save("c"))).toBe("refused:KST_SERVER_TRANSPORT_UNAVAILABLE");
    expect(sent).toEqual(["ref:save"]);
  });

  it("refuses a release whose reveal finds the preview's correlations still installed", async () => {
    const m = await mount(savedFiles, noRows);
    const opened: PreviewTransport[] = [];
    expect(await previewing(m, "e1", opened)).toBe(true);
    await settle();
    await expect(m.update(candidateFiles, noRows)).rejects.toThrow(/native-query-image-mismatch/);
    expect(m.host.textContent).toBe("candidate");
  });
});

describe("an agent preview's component reads", () => {
  /**
   * The candidate `files` with `reads` rows as a preview successor over `m`'s running release,
   * whose server identities are `table`.
   */
  async function previewing(
    m: Mounted,
    store: ClientStore,
    epoch: string,
    files: Files,
    opened: PreviewTransport[],
    table: NativeServerIdentitiesV1 = TABLE,
    /** The preview's carried server-side value, installed and restored as boot's preview does. */
    serverSide?: string,
  ) {
    const issuedCandidate = await issued(files, 1);
    const candidate = delivered(issuedCandidate.prepared, rowsOf(issuedCandidate.nf, ["tasks"]));
    const saved = m.saved();
    let prior: string | undefined;
    return previewInterpretedCandidate({
      store,
      epoch,
      recordId: candidate.recordId,
      record: candidate.record,
      units: new Map([...candidate.units.values()].map((unit) => [unit.unit.path, unit])),
      correspondence: {
        previous: saved.recordId,
        next: candidate.recordId,
        step: "candidate",
        breaks: [],
      },
      ...(serverSide === undefined
        ? {}
        : {
            onBegin: () => {
              prior = setManagedQueryServerSide(m.store, serverSide);
            },
            onEnd: (reason: string) => {
              if (reason !== "release") setManagedQueryServerSide(m.store, prior);
            },
          }),
      bindTransport: (slots) => {
        const transport = previewTransportBinder(
          m.store,
          {
            bind: () => {
              throw new Error("unexpected operation binding");
            },
            bindQuery: m.sourceBinder as never,
            beginManagedActionBindings: () => ({
              bind: () => {
                throw new Error("unexpected Managed Router action binding");
              },
              commit: () => undefined,
              abort: () => undefined,
            }),
          },
          table,
          slots,
        );
        opened.push(transport);
        return transport;
      },
    });
  }

  const app = (label: string): Files => {
    const files = main();
    return {
      ...files,
      [MAIN]: files[MAIN]!.replace("return <div>{show()", `return <div title="${label}">{show()`),
    };
  };
  it("re-runs the saved reader over the saved reads when a failing candidate reverts: a preview's, then a release's over a preview", async () => {
    const m = await mount(main(), (nf) => rowsOf(nf, ["tasks"]));
    const facet = m.store._$clientStore!;
    const saved = [site(m.rows[0]!, '["k"]')];
    expect(view(m.store)).toEqual(saved);
    // The candidate's reader reads, then throws: its attempt reverts inside the update.
    const failing = main({
      board: "bad",
      read: 'tasks("k"); if (label === "bad") throw new Error("board failed");',
    });
    const opened: PreviewTransport[] = [];
    await expect(previewing(m, facet, "e1", failing, opened)).rejects.toMatchObject({
      params: { reason: "component-failed" },
    });
    await settle();
    expect(m.host.textContent).toBe("one");
    // Classified by the saved rows: the saved run re-ran after the candidate's reads were unbound.
    expect(view(m.store)).toEqual(saved);

    // A release over an open preview fails the same way: the saved reads come back, not the
    // preview's, which its graph step ended first.
    expect(await previewing(m, facet, "e2", main({ board: "two" }), opened)).toBe(true);
    await settle();
    expect(m.host.textContent).toBe("two");
    revealStart = () => opened.at(-1)?.abort();
    await expect(m.update(failing, (nf) => rowsOf(nf, ["tasks"]))).rejects.toMatchObject({
      params: { reason: "component-failed" },
    });
    await settle();
    expect(m.host.textContent).toBe("one");
    expect(view(m.store)).toEqual(saved);
  });

  it("re-runs the saved reader over the saved reads when a release over a preview throws as it applies", async () => {
    const m = await mount(main(), (nf) => rowsOf(nf, ["tasks"]));
    const facet = m.store._$clientStore!;
    const saved = [site(m.rows[0]!, '["k"]')];
    const opened: PreviewTransport[] = [];
    expect(await previewing(m, facet, "e1", main({ board: "two" }), opened)).toBe(true);
    await settle();
    expect(m.host.textContent).toBe("two");
    revealStart = () => opened.at(-1)?.abort();
    // The release names a predecessor the instance does not run: its update throws before it
    // runs anything, so no revert puts the saved reads back.
    await expect(
      m.update(
        main({ board: "three" }),
        (nf) => rowsOf(nf, ["tasks"]),
        undefined,
        undefined,
        "npr2_other",
      ),
    ).rejects.toThrow();
    await settle();
    expect(m.host.textContent).toBe("one");
    expect(view(m.store)).toEqual(saved);
  });

  it("parks the entries the preview's runs read until each successor's runs read: a newer preview, the saved record, a release", async () => {
    const m = await mount(main(), (nf) => rowsOf(nf, ["tasks"]));
    const facet = m.store._$clientStore!;
    const reads = facet.managedQueryReads!;
    // The store a preview names, with its parking logged: each begin, and the active reads when it
    // finishes. Without parking, a run that ends closes its entry before the successor's run reads.
    const log: string[] = [];
    const store = {
      ...facet,
      managedQueryReads: {
        ...reads,
        beginReplacement: (owners: readonly string[], options?: { readAgain?: "unsettled" }) => {
          log.push(`park:${owners.join(",")}`);
          const finish = reads.beginReplacement(owners, options);
          return () => {
            log.push(`finish:${JSON.stringify(view(m.store))}`);
            finish();
          };
        },
      },
    };
    const opened: PreviewTransport[] = [];
    const preview = (epoch: string, label: string) =>
      previewing(m, store, epoch, app(label), opened);
    const board = "park:app/main.tsx#Board";
    const active = (files: Files) => async () => {
      const nf = (await issued(files, 1)).nf;
      return `finish:${JSON.stringify([site(rowsOf(nf, ["tasks"])[0]!, '["k"]')])}`;
    };
    const two = await active(app("two"))();

    expect(await preview("e1", "two")).toBe(true);
    await settle();
    expect(m.host.querySelector("div")!.title).toBe("two");
    expect(log.splice(0)).toEqual([board, two]);

    // A newer preview: the first one's runs park as it ends, the saved runs as the newer one runs.
    expect(await preview("e2", "three")).toBe(true);
    await settle();
    expect(m.host.querySelector("div")!.title).toBe("three");
    const three = await active(app("three"))();
    expect(log.splice(0)).toEqual([board, board, three, three]);

    revertClientPreview(facet);
    await settle();
    expect(m.host.querySelector("div")!.title).toBe("");
    expect(log.splice(0)).toEqual([board, `finish:${JSON.stringify(view(m.store))}`]);

    // A release over a preview: the preview's parking lasts until the release's reveal settles.
    expect(await preview("e3", "two")).toBe(true);
    await settle();
    log.length = 0;
    revealStart = () => opened.at(-1)?.abort();
    await m.update(app("two"), (nf) => rowsOf(nf, ["tasks"]));
    expect(m.host.querySelector("div")!.title).toBe("two");
    expect(log).toEqual([board, `finish:${JSON.stringify(view(m.store))}`]);
  });

  it("reads again under a release an entry whose read the preview's run left in flight", async () => {
    const m = await mount(main({ read: "" }), (nf) => rowsOf(nf, ["tasks"]));
    const facet = m.store._$clientStore!;
    expect(m.host.textContent).toBe("one");
    // The preview's read stays in flight until the save it previews commits; the server then
    // refuses it, since it ran on the preview's server.
    let refuse!: (error: Error) => void;
    answerFetch = () =>
      new Promise((_, reject) => {
        refuse = reject;
      });
    const opened: PreviewTransport[] = [];
    expect(await previewing(m, facet, "e1", reader("two"), opened)).toBe(true);
    await settle();
    expect(m.fetches).toEqual(["sr-load:k"]);
    answerFetch = undefined;

    // The release of the same candidate: its reader's run takes the parked entry and its read.
    revealStart = () => opened.at(-1)?.abort();
    await m.update(reader("two"), (nf) => rowsOf(nf, ["tasks"]));
    refuse(new Error("stale provisional call"));
    await settle();
    expect(m.fetches).toEqual(["sr-load:k", "sr-load:k"]);
    expect(m.host.textContent).toBe("two:sr-load:k");
  });

  it("reads again under a release an entry whose read failed in the preview's run", async () => {
    const m = await mount(main({ read: "" }), (nf) => rowsOf(nf, ["tasks"]));
    const facet = m.store._$clientStore!;
    answerFetch = async () => {
      throw new Error("preview server failed");
    };
    // The failure reaches the reader, which drops it.
    const failing = main({ board: "two", read: 'Promise.resolve(tasks("k")).catch(() => {});' });
    const opened: PreviewTransport[] = [];
    expect(await previewing(m, facet, "e1", failing, opened)).toBe(true);
    await settle();
    expect(m.fetches).toEqual(["sr-load:k"]);
    answerFetch = undefined;

    // The release's reader takes the failed entry and reads it again, past Router's 5 s window too.
    routerNow += 2 * ROUTER_UNTRACKED_MS;
    revealStart = () => opened.at(-1)?.abort();
    await m.update(reader("two"), (nf) => rowsOf(nf, ["tasks"]));
    await settle();
    expect(m.fetches.length).toBeGreaterThan(1);
    expect(m.host.textContent).toBe("two:sr-load:k");
  });

  it("reads again once under the saved record a query without live refresh the reverted preview's server answered", async () => {
    const m = await mount(reader("one"), (nf) => rowsOf(nf, ["tasks"]));
    const facet = m.store._$clientStore!;
    await settle();
    expect(m.host.textContent).toBe("one:sr-load:k");
    // Router's cached answer is revalidated, so the preview's run reads the key afresh.
    revalidateQueries("tasks");
    // The preview's server answers its read; the answer is marked so the test can follow it.
    answerFetch = async () => "preview:k";
    const opened: PreviewTransport[] = [];
    expect(await previewing(m, facet, "e1", reader("two"), opened)).toBe(true);
    await settle();
    expect(m.host.textContent).toBe("two:preview:k");
    answerFetch = undefined;
    const fetched = m.fetches.length;

    // The saved run takes the entry back. Its reference id is unchanged, but the preview's server
    // may have answered by what the id does not commit to (a row rule, module state); with no live
    // binding to say so, the query reads once after the end.
    revertClientPreview(facet);
    await settle();
    expect(m.fetches.length).toBe(fetched + 1);
    expect(m.host.textContent).toBe("one:sr-load:k");
  });

  it("reads again under the saved record an entry the reverted preview read under another source reference", async () => {
    const m = await mount(reader("one"), (nf) => rowsOf(nf, ["tasks"]));
    const facet = m.store._$clientStore!;
    await settle();
    expect(m.host.textContent).toBe("one:sr-load:k");
    // The preview edits `load`'s body: its carried table moves the query's reference id, and the
    // page re-resolves reads on each table change, as boot's preview does.
    answerFetch = async () => "edited:k";
    const opened: PreviewTransport[] = [];
    const issuedCandidate = await issued(reader("two"), 1);
    const candidate = delivered(issuedCandidate.prepared, rowsOf(issuedCandidate.nf, ["tasks"]));
    const saved = m.saved();
    let restore: (() => void) | undefined;
    expect(
      previewInterpretedCandidate({
        store: facet,
        epoch: "e1",
        recordId: candidate.recordId,
        record: candidate.record,
        units: new Map([...candidate.units.values()].map((unit) => [unit.unit.path, unit])),
        correspondence: {
          previous: saved.recordId,
          next: candidate.recordId,
          step: "candidate",
          breaks: [],
        },
        onBegin: () => {
          const back = m.identities.replace(EDITED_TABLE);
          revalidateChangedNativeQuerySources(m.store, TABLE, EDITED_TABLE);
          restore = () => {
            back();
            revalidateChangedNativeQuerySources(m.store, EDITED_TABLE, TABLE);
          };
        },
        onEnd: () => restore?.(),
        bindTransport: (slots) => {
          const transport = previewTransportBinder(
            m.store,
            {
              bind: () => {
                throw new Error("unexpected operation binding");
              },
              bindQuery: m.sourceBinder as never,
              beginManagedActionBindings: () => ({
                bind: () => {
                  throw new Error("unexpected Managed Router action binding");
                },
                commit: () => undefined,
                abort: () => undefined,
              }),
            },
            TABLE,
            slots,
          );
          opened.push(transport);
          return transport;
        },
      }),
    ).toBe(true);
    await settle();
    expect(m.host.textContent).toBe("two:edited:k");
    answerFetch = undefined;
    const fetched = m.fetches.length;

    revertClientPreview(facet);
    await settle();
    expect(m.fetches.length).toBe(fetched + 1);
    expect(m.host.textContent).toBe("one:sr-load:k");
  });

  // A query without live refresh hears of no change a switch makes, so with no known server-side
  // value each switch reads it once.
  it("reads a query without live refresh once after a preview's apply and once after its end", async () => {
    const m = await mount(reader("one"), (nf) => rowsOf(nf, ["tasks"]));
    const facet = m.store._$clientStore!;
    expect(m.fetches).toEqual(["sr-load:k"]);
    routerNow += 2 * ROUTER_UNTRACKED_MS;
    const opened: PreviewTransport[] = [];
    expect(await previewing(m, facet, "e1", reader("two"), opened)).toBe(true);
    await settle();
    expect(m.host.textContent).toBe("two:sr-load:k");
    routerNow += 2 * ROUTER_UNTRACKED_MS;
    expect(m.fetches).toEqual(["sr-load:k", "sr-load:k"]);
    routerNow += 2 * ROUTER_UNTRACKED_MS;
    revertClientPreview(facet);
    await settle();
    expect(m.host.textContent).toBe("one:sr-load:k");
    expect(m.fetches).toEqual(["sr-load:k", "sr-load:k", "sr-load:k"]);
  });

  // A switch whose server-side value is known and equal to the one the answers were read under
  // changed nothing a server answers: no query without live refresh reads. A preview of its own
  // server carries a value no release has, so its apply and its end each read once.
  it("reads a query without live refresh only after a switch that moves a known server side", async () => {
    const m = await mount(reader("one"), (nf) => rowsOf(nf, ["tasks"]), "s1");
    const facet = m.store._$clientStore!;
    expect(m.fetches).toEqual(["sr-load:k"]);
    const reads: number[] = [];
    const step = async (run: () => Promise<unknown>, label: string) => {
      routerNow += 2 * ROUTER_UNTRACKED_MS;
      const before = m.fetches.length;
      await run();
      await settle();
      reads.push(m.fetches.length - before);
      expect(m.host.textContent).toBe(`${label}:sr-load:k`);
    };
    const released = (label: string, side: string | undefined) => () =>
      m.update(
        reader(label),
        (nf) => rowsOf(nf, ["tasks"]),
        () => setManagedQueryServerSide(m.store, side),
      );
    const opened: PreviewTransport[] = [];
    // A client-only preview's apply and end, then a client-only release: the server side stays.
    await step(() => previewing(m, facet, "e1", reader("two"), opened), "two");
    await step(async () => revertClientPreview(facet), "one");
    await step(released("two", "s1"), "two");
    // A preview of its own server reads at its apply and its end.
    await step(() => previewing(m, facet, "e2", reader("three"), opened, TABLE, "p1"), "three");
    await step(async () => revertClientPreview(facet), "two");
    // A release that moves the server side reads; an unknown one reads every time.
    await step(released("three", "s2"), "three");
    await step(released("four", undefined), "four");
    await step(released("five", undefined), "five");
    await step(released("six", "s2"), "six");
    await step(released("seven", "s2"), "seven");
    expect(reads).toEqual([0, 0, 0, 1, 1, 1, 1, 1, 1, 0]);

    // A preview of its own server applied and ended within one pending switch: the value is the
    // saved one again, but the preview's server answered meanwhile, so the switch still reads.
    const finish = beginManagedQuerySubscriberReplacement(m.store, []);
    // Router's cached answer is revalidated, so the preview's run reads the key from its server.
    revalidateQueries("tasks");
    answerFetch = async () => "preview:k";
    expect(await previewing(m, facet, "e3", reader("eight"), opened, TABLE, "p2")).toBe(true);
    await settle();
    expect(m.host.textContent).toBe("eight:preview:k");
    answerFetch = undefined;
    revertClientPreview(facet);
    finish();
    await settle();
    expect(m.host.textContent).toBe("seven:sr-load:k");
  });

  // A changed source's revalidation is the switch's read of its query under the server side it ran
  // under only: a preview of its own server that keeps the table, opened before the switch's read,
  // makes the switch read the query again.
  it("reads a changed source's query again when another server side opens before the switch's read", async () => {
    const m = await mount(reader("one"), (nf) => rowsOf(nf, ["tasks"]), "s1");
    const facet = m.store._$clientStore!;
    routerNow += 2 * ROUTER_UNTRACKED_MS;
    // An update in flight keeps the release's switch read pending until the preview is open.
    const finish = beginManagedQuerySubscriberReplacement(m.store, []);
    answerFetch = async (fetched) => `release:${fetched}`;
    await m.update(
      reader("two"),
      (nf) => rowsOf(nf, ["tasks"]),
      () => {
        m.identities.replace(EDITED_TABLE);
        setManagedQueryServerSide(m.store, "s2");
        revalidateChangedNativeQuerySources(m.store, TABLE, EDITED_TABLE);
      },
    );
    await settle();
    expect(m.host.textContent).toBe("two:release:sr-load:k");
    answerFetch = async (fetched) => `preview:${fetched}`;
    const opened: PreviewTransport[] = [];
    expect(await previewing(m, facet, "e1", reader("three"), opened, EDITED_TABLE, "p1")).toBe(
      true,
    );
    finish();
    await settle();
    expect(m.host.textContent).toBe("three:preview:sr-load:k");
  });

  // A read under an open preview's table presents the preview, so a release's switch reads it
  // again even when the read went out within the same pending switch, as a streamed save's do.
  it("reads again after a release a key first read under an open preview's table", async () => {
    const m = await mount(readerOf("one", ["k"]), (nf) => rowsOf(nf, ["tasks"]));
    const facet = m.store._$clientStore!;
    expect(m.fetches).toEqual(["sr-load:k"]);
    // An update in flight keeps the preview's switch read pending until after the release.
    const finish = beginManagedQuerySubscriberReplacement(m.store, []);
    const previewTable = tableWith("sr-load");
    m.identities.replace(previewTable);
    const opened: PreviewTransport[] = [];
    expect(await previewing(m, facet, "e1", readerOf("two", ["k", "j"]), opened)).toBe(true);
    await settle();
    expect([...m.fetches].sort()).toEqual(["sr-load:j", "sr-load:k"]);
    const releaseTable = tableWith("sr-load");
    revealStart = () => opened.at(-1)?.abort();
    await m.update(
      readerOf("two", ["k", "j"]),
      (nf) => rowsOf(nf, ["tasks"]),
      () => m.identities.replace(releaseTable),
      () => revalidateChangedNativeQuerySources(m.store, previewTable, releaseTable),
    );
    finish();
    await settle();
    // One switch read of each key the page shows, `j`'s under the release's table too.
    expect([...m.fetches].sort()).toEqual(["sr-load:j", "sr-load:j", "sr-load:k", "sr-load:k"]);
    expect(m.host.textContent).toBe("two:sr-load:k:sr-load:j");
  });

  // Warm = cold for the page's skips across in-place updates: a re-run reader takes its parked
  // entry and Router entry, and a query without live refresh reads once per switch that moves the
  // server side, whether a changed source or the switch itself asks, and not after one that keeps
  // it (a client-only edit, by release and by preview). The test server answers from its code (the
  // query's reference id, which commits to the body and every declaration it reaches), its
  // environment and its rows; the preview's server admits one more row, which no reference id
  // records. Each release names the host's server-side value: a new one wherever the server moved.
  // The page learns of the environment, which no table records, from the live binding's `refresh`,
  // which reaches the page as a Router revalidation of the key (`live-query-refresh.test.ts`).
  it("shows after each switch of a mixed series what a fresh read shows, and after the last a cold mount's text", async () => {
    const server = { reference: "sr-load", environment: "env-1", rows: 1 };
    const answer = () => `${server.reference}|${server.environment}|${server.rows}`;
    answerFetch = async () => answer();
    const m = await mount(reader("r0"), (nf) => rowsOf(nf, ["tasks"]), "s0");
    const facet = m.store._$clientStore!;
    expect(m.host.textContent).toBe(`r0:${answer()}`);
    let table = TABLE;
    let label = "r0";
    const reads: Record<string, number> = {};
    /** One switch, each past Router's 5 s window; the page then shows a fresh read's value. */
    const step = async (name: string, run: () => Promise<void>) => {
      routerNow += 2 * ROUTER_UNTRACKED_MS;
      const before = m.fetches.length;
      await run();
      await settle();
      reads[name] = m.fetches.length - before;
      expect(m.host.textContent, name).toBe(`${label}:${answer()}`);
    };
    /**
     * A release of Board labelled `next` with the server-side value `side`, whose server gives
     * `load` the reference `reference`.
     */
    const released =
      (next: string, side: string, reference = server.reference) =>
      async () => {
        const prior = table;
        label = next;
        server.reference = reference;
        await m.update(
          reader(next),
          (nf) => rowsOf(nf, ["tasks"]),
          () => {
            table = tableWith(reference);
            m.identities.replace(table);
            setManagedQueryServerSide(m.store, side);
            revalidateChangedNativeQuerySources(m.store, prior, table);
          },
        );
      };
    const opened: PreviewTransport[] = [];
    /** A preview of Board labelled `next`; `side` when it runs its own server. */
    const previewed = (epoch: string, next: string, side?: string) => async () => {
      label = next;
      expect(await previewing(m, facet, epoch, reader(next), opened, table, side)).toBe(true);
    };

    // A new collection the query does not reach: its reference id stays, the server side moves.
    await step("new collection", released("r1", "s1"));
    // A field rename on the table it reads: the collection declaration it reaches moves the id.
    await step("field rename", released("r2", "s2", "sr-load-renamed"));
    await step("body edit", released("r3", "s3", "sr-load-body"));
    await step("client-only edit", released("r3b", "s3"));
    await step("environment change", async () => {
      server.environment = "env-2";
      revalidateQueries("tasks");
    });
    await step("preview applied", async () => {
      server.rows += 1;
      await previewed("e1", "p1", "preview-1")();
    });
    await step("preview reverted", async () => {
      label = "r3b";
      server.rows -= 1;
      revertClientPreview(facet);
    });
    await step("client-only preview applied", previewed("e2", "r4"));
    await step("client-only preview committed", async () => {
      revealStart = () => opened.at(-1)?.abort();
      await released("r4", "s3")();
    });
    expect(reads).toEqual({
      "new collection": 1,
      "field rename": 1,
      "body edit": 1,
      "client-only edit": 0,
      "environment change": 1,
      "preview applied": 1,
      "preview reverted": 1,
      "client-only preview applied": 0,
      "client-only preview committed": 0,
    });

    // A cold mount of the last release at the same server state shows the same text.
    const warm = m.host.textContent;
    for (const close of open.splice(0)) close();
    routerCache.clear();
    // The records name the reference ids they were issued with; the test server answers from its state.
    const cold = await mount(reader("r4"), (nf) => rowsOf(nf, ["tasks"]));
    expect(cold.fetches).toHaveLength(1);
    expect(cold.host.textContent).toBe(warm);
  });
});

/**
 * BUGS #6448 (the 2026-11-26 cafe-menu sweep): a page whose read the host cannot serve shows its own
 * `Errored` fallback. The read's deterministic host fault still reaches the page's report as the
 * system KST_QUERY_PRODUCER_INVARIANT_BROKEN for the reading component, so a save is not reported
 * clean; a user fault the app's fallback catches on purpose reports nothing.
 */
describe("a read failure an authored Errored catches", () => {
  /**
   * Board reads `tasks("k")` under its own `Errored` (`inside`), under App's (`around`), or under
   * none (`none`: Karst's component boundary contains it).
   */
  const caughtReader = (where: "inside" | "around" | "none", board = "one"): Files => {
    const files = main({ board, read: 'const t = createMemo(() => tasks("k"));' });
    const fallback = '<p id="caught">Menu could not be loaded.</p>';
    const source = files[MAIN]!.replace(
      "import { createMemo, createSignal, untrack }",
      "import { createMemo, createSignal, untrack, Errored, Loading }",
    )
      .replace(
        "return <p>{label}</p>;",
        where === "inside"
          ? `return <Errored fallback={${fallback}}><Loading fallback={<p>loading</p>}><p>{label}:{t()}</p></Loading></Errored>;`
          : "return <p>{label}:{t()}</p>;",
      )
      .replace(
        "return <div>{show() ? <Board /> : null}</div>;",
        where !== "around"
          ? "return <div>{show() ? <Board /> : null}</div>;"
          : `return <div><Errored fallback={${fallback}}><Loading fallback={<p>loading</p>}>{show() ? <Board /> : null}</Loading></Errored></div>;`,
      );
    return { ...files, [MAIN]: source };
  };
  const hostFault = () =>
    new ClientExecutionError(
      "KST_QUERY_HOST_AUTHORITY_FAILED",
      "managed query key matches no admitted producer",
      "system",
      { reason: "query-producer-missing" },
      "report-system-fault",
    );

  async function caught(where: "inside" | "around" | "none", failure: () => Error) {
    const diagnostics: LoaderDiagnostic[] = [];
    onReport = (diagnostic) => diagnostics.push(diagnostic);
    answerFetch = async () => {
      throw failure();
    };
    const r = await mount(caughtReader(where), (nf) => rowsOf(nf, ["tasks"]));
    return { r, diagnostics };
  }

  for (const where of ["inside", "around", "none"] as const) {
    it(`reports a host fault caught by ${where === "none" ? "no" : `an Errored ${where}`} the reading component once, as a system fault for it`, async () => {
      const { r, diagnostics } = await caught(where, hostFault);
      // The app's own fallback shows, else Karst's component fallback.
      if (where === "none") {
        expect(r.host.querySelector(`[data-component-error="${MAIN}#Board"]`)).not.toBeNull();
      } else {
        expect(r.host.querySelector("#caught")?.textContent).toBe("Menu could not be loaded.");
        expect(r.host.querySelector("[data-component-error]")).toBeNull();
      }
      expect(diagnostics).toEqual([
        expect.objectContaining({
          code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
          fault: "system",
          repairId: "report-system-fault",
          params: expect.objectContaining({
            slot: `${MAIN}#Board`,
            causeCode: "KST_QUERY_HOST_AUTHORITY_FAILED",
          }),
        }),
      ]);
    });

    // A later save that re-runs Board reattaches its read to the same failed entry: the save
    // applies, the page shows the same fallback as before, and it reports the fault again, so its
    // `rendered` is not clean while the read still fails. BUGS #6453: under App's `Errored` the
    // re-run Board's throw failed the update, which reverted with KST_APP_CLIENT_UPDATE_FAILED.
    it(`applies an edit that re-runs the reader and reports the host fault again (Errored ${where})`, async () => {
      const { r, diagnostics } = await caught(where, hostFault);
      expect(diagnostics).toHaveLength(1);
      // The save's own fetch never settles: only the reattached failure can report.
      answerFetch = () => new Promise(() => undefined);
      await r.update(caughtReader(where, "two"), (nf) => rowsOf(nf, ["tasks"]));
      if (where === "none") {
        expect(r.host.querySelector(`[data-component-error="${MAIN}#Board"]`)).not.toBeNull();
      } else {
        expect(r.host.querySelector("#caught")?.textContent).toBe("Menu could not be loaded.");
        expect(r.host.querySelector("[data-component-error]")).toBeNull();
      }
      expect(diagnostics.slice(1)).toEqual([
        expect.objectContaining({
          code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
          params: expect.objectContaining({ slot: `${MAIN}#Board` }),
        }),
      ]);
    });
  }

  // BUGS #6453: an edit that removes App's `Errored` re-runs Board under no authored boundary: its
  // own boundary contains the reattached failure, and the save applies.
  it("applies an edit that removes the Errored around a reader whose read failed", async () => {
    const { r, diagnostics } = await caught("around", hostFault);
    answerFetch = () => new Promise(() => undefined);
    await r.update(caughtReader("none", "two"), (nf) => rowsOf(nf, ["tasks"]));
    expect(r.host.querySelector("#caught")).toBeNull();
    expect(r.host.querySelector(`[data-component-error="${MAIN}#Board"]`)).not.toBeNull();
    expect(diagnostics.slice(1)).toEqual([
      expect.objectContaining({
        code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
        params: expect.objectContaining({ slot: `${MAIN}#Board` }),
      }),
    ]);
  });

  // BUGS #6453: the re-run Board reads the failed memo in its body, which throws out of the run
  // itself; the save applies all the same.
  it("applies an edit whose re-run reader reads the failed read in its body", async () => {
    const { r, diagnostics } = await caught("around", hostFault);
    answerFetch = () => new Promise(() => undefined);
    const files = caughtReader("around", "two");
    await r.update(
      {
        ...files,
        [MAIN]: files[MAIN]!.replace(
          "return <p>{label}:{t()}</p>;",
          "const v = t(); return <p>{label}:{v}</p>;",
        ),
      },
      (nf) => rowsOf(nf, ["tasks"]),
    );
    expect(r.host.querySelector("#caught")?.textContent).toBe("Menu could not be loaded.");
    expect(diagnostics.slice(1)).toEqual([
      expect.objectContaining({
        code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
        params: expect.objectContaining({ slot: `${MAIN}#Board` }),
      }),
    ]);
  });

  // BUGS #6453: Board hands its reattached failure to App's `Errored` during the attempt; another
  // error of the same save still reverts it, and the page shows the running revision again.
  it("reverts an edit that also throws elsewhere, back to the running revision's fallback", async () => {
    const { r } = await caught("around", hostFault);
    answerFetch = () => new Promise(() => undefined);
    const shown = r.host.innerHTML;
    const files = caughtReader("around", "two");
    await expect(
      r.update(
        {
          ...files,
          [MAIN]: files[MAIN]!.replace(
            "export default function App() { return <div>",
            'const explode = (): string => { throw new Error("boom"); }; export default function App() { return <div>{explode()}',
          ),
        },
        (nf) => rowsOf(nf, ["tasks"]),
      ),
    ).rejects.toMatchObject({ code: "KST_APP_CLIENT_UPDATE_FAILED" });
    await settle();
    expect(r.host.innerHTML).toBe(shown);
  });

  // BUGS #6453: a user fault the app's `Errored` catches on purpose does not fail a save that
  // re-runs its reader either; the page shows the app's fallback and reports nothing, as before.
  it("applies an edit that re-runs a reader whose user fault App's Errored catches", async () => {
    const { r, diagnostics } = await caught("around", () =>
      markComponentCause(
        new ClientExecutionError(
          "KST_UNCAUGHT_THROW",
          "Error: no such menu",
          "user",
          { add: [], remove: [] },
          "inspect-thrown-value",
        ),
      ),
    );
    answerFetch = () => new Promise(() => undefined);
    await r.update(caughtReader("around", "two"), (nf) => rowsOf(nf, ["tasks"]));
    expect(r.host.querySelector("#caught")?.textContent).toBe("Menu could not be loaded.");
    expect(diagnostics).toEqual([]);
  });

  // BUGS #6452: the page counts as failing while an instance's read still fails, whatever another
  // instance of the same slot runs; unmounting that instance ends its failure.
  it("keeps the page failing while one instance's Errored shows a host fault, after another instance of the slot runs clean", async () => {
    const files = main({ read: "" });
    const source = files[MAIN]!.replace(
      "import { createMemo, createSignal, untrack }",
      "import { createMemo, createSignal, untrack, Errored, Loading }",
    )
      .replace(
        /function Board\(\) \{.*?\} export default/u,
        "export const [more, setMore] = createSignal(true); " +
          "function Board(props: { k: string }) { const t = createMemo(() => tasks(props.k)); return <p>{props.k}:{t()}</p>; } export default",
      )
      .replace(
        "return <div>{show() ? <Board /> : null}</div>;",
        'return <div>{show() ? <Errored fallback={<p id="caught">Menu could not be loaded.</p>}><Loading fallback={<p>loading</p>}><Board k="bad" /></Loading></Errored> : null}{more() ? <Board k="good" /> : null}</div>;',
      );
    const diagnostics: LoaderDiagnostic[] = [];
    onReport = (diagnostic) => diagnostics.push(diagnostic);
    answerFetch = async (fetched) => {
      if (fetched.endsWith(":bad")) throw hostFault();
      return fetched;
    };
    const r = await mount({ ...files, [MAIN]: source }, (nf) => rowsOf(nf, ["tasks"]));
    const setMore = interpretedGraphOf(r.store._$clientStore!).handle.read(MAIN, "setMore") as (
      value: boolean,
    ) => void;
    expect(r.host.querySelector("#caught")?.textContent).toBe("Menu could not be loaded.");
    expect(r.host.textContent).toContain("good:sr-load:good");
    expect(diagnostics.map((d) => d.code)).toEqual(["KST_QUERY_PRODUCER_INVARIANT_BROKEN"]);
    expect(anySlotFailing()).toBe(true);
    // The good instance mounts again: a clean run of Board's slot.
    setMore(false);
    await settle();
    setMore(true);
    await settle();
    expect(r.host.textContent).toContain("good:sr-load:good");
    expect(r.host.querySelector("#caught")).not.toBeNull();
    expect(anySlotFailing()).toBe(true);
    // The failed instance unmounts with its fallback: nothing on the page fails any more.
    r.setShow(false);
    await settle();
    expect(r.host.querySelector("#caught")).toBeNull();
    expect(anySlotFailing()).toBe(false);
  });

  it("reports nothing for a user fault the app's Errored catches", async () => {
    const { r, diagnostics } = await caught("inside", () =>
      markComponentCause(
        new ClientExecutionError(
          "KST_UNCAUGHT_THROW",
          "Error: no such menu",
          "user",
          { add: [], remove: [] },
          "inspect-thrown-value",
        ),
      ),
    );
    expect(r.host.querySelector("#caught")?.textContent).toBe("Menu could not be loaded.");
    expect(diagnostics).toEqual([]);
  });
});

/**
 * A server code fault: the read's server function crashed, which is not an answer its author wrote.
 * The reading component reports it as its own page failure whether Karst's boundary or an app
 * `Errored` shows the fallback, once per query and component until the query answers or code lands.
 */
describe("a read whose server function's code fails", () => {
  const BOARD = `${MAIN}#Board`;
  const DURABILITY = "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN";
  const INTERPRETED = "KST_INTERPRETED_FORM_UNSUPPORTED";
  type Where = "inside" | "around" | "none";
  /** A server function's answer as the client builds it (`throwCoded`). */
  const answered = (
    code: string,
    message: string,
    fault: "user" | "system",
    params: Record<string, string | readonly string[]>,
    repairId = "report-system-fault",
  ) => markServerAnswer(new ClientExecutionError(code, message, fault, params, repairId));
  /** An uncoded throw in the handler, whose text the server keeps: the answer's is fixed. */
  const crashed = () =>
    answered(DURABILITY, "durable invocation system invariant", "system", {
      phase: "handler",
      invocationId: "invocation-1",
    });
  /** An interpreted server function's uncaught runtime error. */
  const interpretedCrash = () => answered(INTERPRETED, INTERPRETED, "user", {});
  const failWith = (failure: () => Error) => {
    answerFetch = async () => {
      throw failure();
    };
  };
  /**
   * One Board per key, each reading `tasks(key)` and, with `both`, `count()`: under its own
   * `Errored` (`inside`), under App's (`around`), or under none (Karst's boundary contains it).
   */
  const boards = (where: Where, keys: readonly string[] = ["k"], both = false, label = "one") => {
    const files = main({
      board: label,
      read:
        "const t = createMemo(() => tasks(props.k));" +
        (both ? " const c = createMemo(() => count());" : ""),
    });
    const fallback = '<p class="caught">failed</p>';
    const shown = `<p>{label}:{t()}</p>${both ? "<p>{c()}</p>" : ""}`;
    const list = `<>${keys.map((key) => `<Board k="${key}" />`).join("")}</>`;
    return {
      ...files,
      [MAIN]: files[MAIN]!.replace(
        "import { createMemo, createSignal, untrack }",
        "import { createMemo, createSignal, untrack, Errored, Loading }",
      )
        .replace("function Board() {", "function Board(props: { k: string }) {")
        .replace(
          "return <p>{label}</p>;",
          where === "inside"
            ? `return <Errored fallback={${fallback}}><Loading fallback={<p>loading</p>}>${shown}</Loading></Errored>;`
            : `return <>${shown}</>;`,
        )
        .replace(
          "return <div>{show() ? <Board /> : null}</div>;",
          where === "around"
            ? `return <div><Errored fallback={${fallback}}><Loading fallback={<p>loading</p>}>{show() ? ${list} : null}</Loading></Errored></div>;`
            : `return <div>{show() ? ${list} : null}</div>;`,
        ),
    };
  };
  const reads = (names: readonly string[]) => (nf: NormNode) => rowsOf(nf, names);
  async function mounted(files: Files, names: readonly string[] = ["tasks"]) {
    const diagnostics: LoaderDiagnostic[] = [];
    onReport = (diagnostic) => diagnostics.push(diagnostic);
    const r = await mount(files, reads(names));
    return { r, diagnostics };
  }
  /** Every read of `name` fetches again, as a retry, a revalidation or a live refresh makes it. */
  const readAgain = async (name = "tasks") => {
    routerNow += ROUTER_UNTRACKED_MS;
    revalidateQueries(name);
    await settle();
  };
  const report = (causeCode: string, query = "tasks") =>
    expect.objectContaining({
      code: "KST_AUTHORED_CODE_FAILED",
      fault: "user",
      repairId: "fix-node-body",
      // The whole of what the page says of the fault: no phase, invocation id or server name.
      params: {
        slot: BOARD,
        causeCode,
        causeMessage: `query "${query}": the server function this query calls failed, not this component`,
      },
    });

  for (const where of ["inside", "around", "none"] as const) {
    it(`reports the crash for the reading component, by the query's Router name (Errored ${where})`, async () => {
      failWith(crashed);
      const { r, diagnostics } = await mounted(boards(where));
      if (where === "none") {
        expect(r.host.querySelector(`[data-component-error="${BOARD}"]`)).not.toBeNull();
      } else {
        expect(r.host.querySelector(".caught")?.textContent).toBe("failed");
        expect(r.host.querySelector("[data-component-error]")).toBeNull();
      }
      expect(diagnostics).toEqual([report(DURABILITY)]);
      expect(anySlotFailing()).toBe(true);
      // The server function is `load`, served as `sr-load`: neither is the page's to name, nor is
      // any text of its answer.
      expect(JSON.stringify(diagnostics)).not.toMatch(/load|invocation-1|handler|durable/u);
    });

    it(`reports ten failing readers, a retry and a revalidation once (Errored ${where})`, async () => {
      failWith(crashed);
      const keys = Array.from({ length: 10 }, (_, index) => `k${index}`);
      const { r, diagnostics } = await mounted(boards(where, keys));
      expect(r.fetches).toHaveLength(10);
      await readAgain();
      await readAgain();
      expect(r.fetches).toHaveLength(30);
      expect(diagnostics).toEqual([report(DURABILITY)]);
      expect(anySlotFailing()).toBe(true);
    });

    const failedShown = (r: { host: HTMLElement }) => {
      expect(r.host.textContent).not.toContain("sr-load:k");
      if (where === "none") {
        expect(r.host.querySelector(`[data-component-error="${BOARD}"]`)).not.toBeNull();
      } else {
        expect(r.host.querySelector(".caught")?.textContent).toBe("failed");
        expect(r.host.querySelector("[data-component-error]")).toBeNull();
      }
    };

    // A refresh under one query version (a row the server function crashes on, then a
    // revalidation) keeps the entry's value: its crash still fails the reader as a first load does.
    it(`fails the reader when a refresh of its shown value crashes, once per outage (Errored ${where})`, async () => {
      const { r, diagnostics } = await mounted(boards(where));
      expect(r.host.textContent).toBe("one:sr-load:k");
      failWith(crashed);
      await readAgain();
      expect(r.fetches).toHaveLength(2);
      failedShown(r);
      expect(diagnostics).toEqual([report(DURABILITY)]);
      expect(anySlotFailing()).toBe(true);
      expect(JSON.stringify(diagnostics)).not.toMatch(/load|invocation-1|handler|durable/u);
      // More failed refreshes and a reader mounted afresh in the same outage add no report.
      await readAgain();
      await readAgain();
      r.setShow(false);
      await settle();
      routerNow += 2 * ROUTER_UNTRACKED_MS;
      r.setShow(true);
      await settle();
      failedShown(r);
      expect(diagnostics).toHaveLength(1);
      // An answer shows the new value and ends the outage; a later crash is reported again.
      answerFetch = async (fetched) => `next:${fetched}`;
      await readAgain();
      expect(r.host.textContent).toBe("one:next:sr-load:k");
      failWith(crashed);
      await readAgain();
      failedShown(r);
      expect(diagnostics).toEqual([report(DURABILITY), report(DURABILITY)]);
      expect(anySlotFailing()).toBe(true);
    });

    // The read that failed answers and its reader runs clean, so its fallback leaves without
    // Board's body running again: Board's slot fails no more, and a patch that lands other code
    // finds nothing failing.
    for (const crash of ["first load", "refresh"] as const)
      it(`clears the slot's failing mark once a crashed ${crash} answers (Errored ${where})`, async () => {
        const withOther = (label: string): Files => ({
          ...boards(where),
          "app/other.tsx": `export function Other() { return <i>${label}</i>; }`,
        });
        if (crash === "first load") failWith(crashed);
        const { r } = await mounted(withOther("a"));
        if (crash === "refresh") {
          failWith(crashed);
          await readAgain();
        }
        failedShown(r);
        expect(anySlotFailing()).toBe(true);
        answerFetch = async (fetched) => `next:${fetched}`;
        await readAgain();
        expect(r.host.textContent).toBe("one:next:sr-load:k");
        expect(anySlotFailing()).toBe(false);
        await r.update(withOther("b"), reads(["tasks"]));
        expect(r.host.textContent).toBe("one:next:sr-load:k");
        expect(anySlotFailing()).toBe(false);
      });

    // Two Boards fail. One answers while the other's read is still in flight, so it throws nothing
    // again: the slot stays failing until that one answers too.
    it(`keeps the slot failing while another of its reads has not answered (Errored ${where})`, async () => {
      failWith(crashed);
      await mounted(boards(where, ["k0", "k1"]));
      expect(anySlotFailing()).toBe(true);
      let answerK0!: () => void;
      answerFetch = (fetched) =>
        fetched.endsWith(":k0")
          ? new Promise((resolve) => (answerK0 = () => resolve(`next:${fetched}`)))
          : Promise.resolve(`next:${fetched}`);
      await readAgain();
      expect(anySlotFailing()).toBe(true);
      answerK0();
      await settle();
      expect(anySlotFailing()).toBe(false);
    });

    // Each crash supersedes the read's last one: the slot holds one mark however often it crashes.
    it(`keeps one mark for a read that crashes again and again (Errored ${where})`, async () => {
      const { r } = await mounted(boards(where));
      failWith(crashed);
      await readAgain();
      await readAgain();
      expect(r.fetches).toHaveLength(3);
      failedShown(r);
      expect(readMarkCountForTest(BOARD)).toBe(1);
      answerFetch = async (fetched) => `next:${fetched}`;
      await readAgain();
      expect(r.host.textContent).toBe("one:next:sr-load:k");
      expect(readMarkCountForTest(BOARD)).toBe(0);
      expect(anySlotFailing()).toBe(false);
    });

    // Board's other memo throws a render error of its own: the read's answer leaves it failing.
    it(`keeps the slot failing on another cause once the crashed read answers (Errored ${where})`, async () => {
      const files = boards(where);
      const { r } = await mounted({
        ...files,
        [MAIN]: files[MAIN]!.replace(
          "function Board(",
          "export const [boom, setBoom] = createSignal(false); function Board(",
        )
          .replace(
            "const t = createMemo(() => tasks(props.k));",
            'const t = createMemo(() => tasks(props.k)); const z = createMemo(() => { if (boom()) throw new Error("boom"); return ""; });',
          )
          .replace("{label}:{t()}</p>", "{label}:{t()}{z()}</p>"),
      });
      expect(r.host.textContent).toBe("one:sr-load:k");
      (
        interpretedGraphOf(r.store._$clientStore!).handle.read(MAIN, "setBoom") as (
          value: boolean,
        ) => void
      )(true);
      await settle();
      failWith(crashed);
      await readAgain();
      failedShown(r);
      answerFetch = async (fetched) => `next:${fetched}`;
      await readAgain();
      failedShown(r);
      expect(anySlotFailing()).toBe(true);
    });

    // A child renders the memo's value: the child's boundary catches the crash, and the read's
    // answer clears the child's slot.
    it(`clears the mark of a child that renders the crashed read once it answers (Errored ${where})`, async () => {
      const files = boards(where);
      const { r } = await mounted({
        ...files,
        [MAIN]: files[MAIN]!.replace(
          "function Board(",
          "function Row(props: { v: string }) { return <p>{props.v}</p>; } function Board(",
        ).replace("<p>{label}:{t()}</p>", "<Row v={t()} />"),
      });
      expect(r.host.textContent).toBe("sr-load:k");
      failWith(crashed);
      await readAgain();
      expect(r.host.textContent).not.toContain("sr-load:k");
      if (where === "none")
        expect(r.host.querySelector(`[data-component-error="${MAIN}#Row"]`)).not.toBeNull();
      expect(anySlotFailing()).toBe(true);
      answerFetch = async (fetched) => `next:${fetched}`;
      await readAgain();
      expect(r.host.textContent).toBe("next:sr-load:k");
      expect(anySlotFailing()).toBe(false);
    });

    it(`fails the reader when a switch's read of its shown value crashes (Errored ${where})`, async () => {
      const { r, diagnostics } = await mounted(boards(where));
      expect(r.host.textContent).toBe("one:sr-load:k");
      failWith(crashed);
      beginManagedQuerySubscriberReplacement(r.store, [])();
      await settle();
      expect(r.fetches).toHaveLength(2);
      failedShown(r);
      expect(diagnostics).toEqual([report(DURABILITY)]);
    });

    // Another argument list's answer ends nothing while a refresh of one still holds the crash.
    it(`reports a crashed refresh once while another key of the query answers (Errored ${where})`, async () => {
      let crashing = false;
      answerFetch = async (fetched) => {
        if (crashing && fetched.endsWith(":k0")) throw crashed();
        return fetched;
      };
      const { r, diagnostics } = await mounted(boards(where, ["k0", "k1"]));
      expect(r.host.textContent).toContain("sr-load:k0");
      crashing = true;
      for (let revalidation = 0; revalidation < 3; revalidation += 1) await readAgain();
      expect(r.fetches.filter((fetched) => fetched.endsWith(":k0"))).toHaveLength(4);
      expect(r.host.textContent).not.toContain("sr-load:k0");
      expect(diagnostics).toEqual([report(DURABILITY)]);
    });

    // Another argument list of the query that answers ends nothing while a read still holds the
    // crash: the outage is the query's, and it lasts until no open read of it holds the fault.
    it(`reports once while another key of the query answers, and again once the failing key recovered (Errored ${where})`, async () => {
      let crashing = true;
      answerFetch = async (fetched) => {
        if (crashing && fetched.endsWith(":k0")) throw crashed();
        return fetched;
      };
      const { r, diagnostics } = await mounted(boards(where, ["k0", "k1"]));
      for (let revalidation = 0; revalidation < 3; revalidation += 1) await readAgain();
      expect(r.fetches.filter((fetched) => fetched.endsWith(":k0"))).toHaveLength(4);
      expect(diagnostics).toEqual([report(DURABILITY)]);
      // `k0` answers: the outage ended. A reader mounted later meets a new one.
      crashing = false;
      await readAgain();
      expect(r.host.textContent).toContain("sr-load:k0");
      expect(diagnostics).toHaveLength(1);
      crashing = true;
      r.setShow(false);
      await settle();
      routerNow += 2 * ROUTER_UNTRACKED_MS;
      r.setShow(true);
      await settle();
      expect(diagnostics).toEqual([report(DURABILITY), report(DURABILITY)]);
    });

    // The `Errored`'s reset runs both readers again: the failing key is fetched again, the other
    // answers from Router's cache, and the outage goes on.
    if (where === "around")
      it("reports once across an Errored's resets while another key of the query answers", async () => {
        answerFetch = async (fetched) => {
          if (fetched.endsWith(":k0")) throw crashed();
          return fetched;
        };
        const files = boards(where, ["k0", "k1"]);
        const { r, diagnostics } = await mounted({
          ...files,
          [MAIN]: files[MAIN]!.replace(
            'fallback={<p class="caught">failed</p>}',
            'fallback={(error, reset) => <button class="again" onClick={reset}>again</button>}',
          ),
        });
        for (let retry = 0; retry < 3; retry += 1) {
          routerNow += 2 * ROUTER_UNTRACKED_MS;
          (r.host.querySelector(".again") as HTMLButtonElement).click();
          await settle();
        }
        expect(r.fetches.filter((fetched) => fetched.endsWith(":k0"))).toHaveLength(4);
        expect(diagnostics).toEqual([report(DURABILITY)]);
      });

    // A release that changes the server function's body moves the query's version with its source
    // reference, so the page's reader takes a new entry, which holds no value: the new body's crash
    // shows the fallback and is reported, on a page that showed the old body's value.
    it(`reports a release whose new server function body crashes on a page that showed its value (Errored ${where})`, async () => {
      const { r, diagnostics } = await mounted(boards(where));
      expect(r.host.textContent).toBe("one:sr-load:k");
      failWith(crashed);
      routerNow += 2 * ROUTER_UNTRACKED_MS;
      r.identities.replace(EDITED_TABLE);
      revalidateChangedNativeQuerySources(r.store, TABLE, EDITED_TABLE);
      await settle();
      expect(r.fetches).toHaveLength(2);
      expect(r.host.textContent).not.toContain("sr-load:k");
      if (where === "none") {
        expect(r.host.querySelector(`[data-component-error="${BOARD}"]`)).not.toBeNull();
      } else {
        expect(r.host.querySelector(".caught")?.textContent).toBe("failed");
      }
      expect(diagnostics).toEqual([report(DURABILITY)]);
      expect(anySlotFailing()).toBe(true);
    });

    // A release starts a new episode: the re-run reader reads again, and its crash is reported, so
    // the release's `rendered` is not clean while the server function still fails.
    it(`reports again after a release that re-runs the reader (Errored ${where})`, async () => {
      failWith(crashed);
      const { r, diagnostics } = await mounted(boards(where));
      await readAgain();
      expect(diagnostics).toHaveLength(1);
      await r.update(boards(where, ["k"], false, "two"), reads(["tasks"]));
      expect(r.fetches).toHaveLength(3);
      expect(diagnostics).toEqual([report(DURABILITY), report(DURABILITY)]);
    });
  }

  // The `Errored`'s reset reads the crashed key again, as after a first load's crash.
  it("reads a crashed refresh's key again at an Errored's reset, and shows its answer", async () => {
    const files = boards("around");
    const { r, diagnostics } = await mounted({
      ...files,
      [MAIN]: files[MAIN]!.replace(
        'fallback={<p class="caught">failed</p>}',
        'fallback={(error, reset) => <button class="again" onClick={reset}>again</button>}',
      ),
    });
    failWith(crashed);
    await readAgain();
    expect(r.host.textContent).toBe("again");
    answerFetch = async (fetched) => `next:${fetched}`;
    routerNow += 2 * ROUTER_UNTRACKED_MS;
    (r.host.querySelector(".again") as HTMLButtonElement).click();
    await settle();
    expect(r.fetches).toHaveLength(3);
    expect(r.host.textContent).toBe("one:next:sr-load:k");
    expect(diagnostics).toEqual([report(DURABILITY)]);
  });

  it("reports the interpreted executor's runtime error as the same page failure", async () => {
    failWith(interpretedCrash);
    const { diagnostics } = await mounted(boards("around"));
    expect(diagnostics).toEqual([report(INTERPRETED)]);
  });

  it("reports a second query's crash, and the same query's crash of another kind", async () => {
    failWith(crashed);
    const { diagnostics } = await mounted(boards("around", ["k"], true), ["tasks", "count"]);
    expect(diagnostics).toHaveLength(2);
    expect(diagnostics).toEqual(
      expect.arrayContaining([report(DURABILITY, "tasks"), report(DURABILITY, "count")]),
    );
    failWith(interpretedCrash);
    await readAgain("tasks");
    expect(diagnostics.slice(2)).toEqual([report(INTERPRETED, "tasks")]);
  });

  // A body edit of the server function moves its reference id and query version and changes no
  // client code: the page's reader takes the new version's entry under the release's table, and
  // its crash is the new code's.
  it("reports again when the query's server function changed and no client code did", async () => {
    failWith(crashed);
    const { r, diagnostics } = await mounted(boards("around"));
    await readAgain();
    expect(diagnostics).toHaveLength(1);
    routerNow += ROUTER_UNTRACKED_MS;
    r.identities.replace(EDITED_TABLE);
    revalidateChangedNativeQuerySources(r.store, TABLE, EDITED_TABLE);
    await settle();
    expect(r.fetches).toHaveLength(3);
    expect(diagnostics).toEqual([report(DURABILITY), report(DURABILITY)]);
  });

  it.each([
    [
      "a deliberate throw",
      () =>
        answered(
          "KST_UNCAUGHT_THROW",
          "Error: no such menu",
          "user",
          { add: [], remove: [] },
          "inspect-thrown-value",
        ),
    ],
    [
      "an access refusal",
      () =>
        answered(
          "KST_ACCESS_RULE_DENIED",
          "the access rule denies this read",
          "user",
          { collection: "tasks" },
          "fix-access-rule",
        ),
    ],
    [
      "a durability fault of another phase",
      () =>
        answered(DURABILITY, "durable invocation system invariant", "system", {
          phase: "settle",
          invocationId: "invocation-1",
        }),
    ],
    [
      // Authored code can build the error; only an answer the runtime built is a server's.
      "a value the query's own code threw with the handler fault's code",
      () => new ClientExecutionError(DURABILITY, "forged", "system", { phase: "handler" }, "x"),
    ],
  ])("reports nothing for %s an app Errored catches", async (_name, failure) => {
    failWith(failure);
    const { r, diagnostics } = await mounted(boards("around"));
    expect(r.host.querySelector(".caught")?.textContent).toBe("failed");
    await readAgain();
    expect(diagnostics).toEqual([]);
  });

  // Only a server code fault fails a refresh's reader: an answer its author wrote, and a server
  // that could not be reached, keep the value the page shows.
  it.each([
    [
      "a deliberate throw",
      () =>
        answered(
          "KST_UNCAUGHT_THROW",
          "Error: no such menu",
          "user",
          { add: [], remove: [] },
          "inspect-thrown-value",
        ),
    ],
    [
      "an access refusal",
      () =>
        answered(
          "KST_ACCESS_RULE_DENIED",
          "the access rule denies this read",
          "user",
          { collection: "tasks" },
          "fix-access-rule",
        ),
    ],
    [
      "an unreachable server",
      () =>
        new ClientExecutionError(
          "KST_SERVER_TRANSPORT_UNAVAILABLE",
          "server-operation transport unavailable",
          "system",
          { phase: "pre-accept" },
          "retry-after",
        ),
    ],
  ])("keeps the shown value when a refresh fails with %s", async (_name, failure) => {
    const { r, diagnostics } = await mounted(boards("around"));
    failWith(failure);
    await readAgain();
    expect(r.fetches).toHaveLength(2);
    expect(r.host.textContent).toBe("one:sr-load:k");
    expect(diagnostics).toEqual([]);
  });

  // No app `Errored`: Karst's boundary contains a read failure outside the class as before, with
  // its cause as received and a report for each failed run.
  it("keeps a contained failure of another cause reported for each failed run", async () => {
    failWith(() =>
      answered(DURABILITY, "durable invocation system invariant", "system", {
        phase: "settle",
        invocationId: "invocation-1",
      }),
    );
    const { r, diagnostics } = await mounted(boards("none"));
    expect(r.host.querySelector(`[data-component-error="${BOARD}"]`)).not.toBeNull();
    await readAgain();
    const contained = expect.objectContaining({
      code: "KST_AUTHORED_CODE_FAILED",
      params: {
        slot: BOARD,
        causeCode: DURABILITY,
        causeMessage: "durable invocation system invariant",
      },
    });
    expect(diagnostics).toEqual([contained, contained]);
  });
});

describe("a read the server could not be reached for", () => {
  const unreachable = () =>
    new ClientExecutionError(
      "KST_SERVER_TRANSPORT_UNAVAILABLE",
      "server-operation transport unavailable",
      "system",
      { phase: "pre-accept" },
      "retry-after",
    );
  const lost = () =>
    new ClientExecutionError(
      "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
      "server-operation transport failed with an unknown acceptance outcome",
      "system",
      { phase: "outcome-unknown" },
      "report-system-fault",
    );
  /** Board reads `tasks("k")`; `inside` puts its own `Errored` around the read. */
  const unreachableReader = (inside: boolean): Files => {
    const files = main({ read: 'const t = createMemo(() => tasks("k"));' });
    return {
      ...files,
      [MAIN]: files[MAIN]!.replace(
        "import { createMemo, createSignal, untrack }",
        "import { createMemo, createSignal, untrack, Errored, Loading }",
      ).replace(
        "return <p>{label}</p>;",
        inside
          ? 'return <Errored fallback={<p id="caught">offline</p>}><Loading fallback={<p>loading</p>}><p>{label}:{t()}</p></Loading></Errored>;'
          : "return <p>{label}:{t()}</p>;",
      ),
    };
  };
  const BOARD = `${MAIN}#Board`;
  /** Two Boards, reading `tasks("bad")` and `tasks("good")`. */
  const twoBoards = (): Files => {
    const files = main({ read: "const t = createMemo(() => tasks(props.k));" });
    return {
      ...files,
      [MAIN]: files[MAIN]!.replace("function Board() {", "function Board(props: { k: string }) {")
        .replace("return <p>{label}</p>;", "return <p>{label}:{t()}</p>;")
        .replace("<Board />", '<><Board k="bad" /><Board k="good" /></>'),
    };
  };

  async function failing(failure: () => Error, inside = false) {
    const diagnostics: LoaderDiagnostic[] = [];
    onReport = (diagnostic) => diagnostics.push(diagnostic);
    answerFetch = async () => {
      throw failure();
    };
    const r = await mount(unreachableReader(inside), (nf) => rowsOf(nf, ["tasks"]));
    return { r, diagnostics };
  }
  const recover = () => {
    answerFetch = undefined;
    // Router's 5 s window: a failed entry no reader holds would otherwise serve the retry.
    routerNow += ROUTER_UNTRACKED_MS;
  };

  it("shows a load failure with Retry for a read that got no answer, reports it as a system fault, and shows the rows after Retry", async () => {
    const { r, diagnostics } = await failing(lost);
    const shown = r.host.querySelector(`[data-read-unavailable="${BOARD}"]`);
    expect(shown?.textContent).toBe("Could not load. Retry");
    expect(r.host.querySelector("[data-component-error]")).toBeNull();
    expect(diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
        fault: "system",
        repairId: "report-system-fault",
        params: expect.objectContaining({ slot: BOARD }),
      }),
    ]);
    expect(anySlotFailing()).toBe(true);
    recover();
    shown!.querySelector("button")!.click();
    await settle();
    expect(r.host.querySelector("[data-read-unavailable]")).toBeNull();
    expect(r.host.textContent).toMatch(/^one:.*:k$/u);
    expect(diagnostics).toHaveLength(1);
    expect(anySlotFailing()).toBe(false);
  });

  // A host or protocol refusal before acceptance: no retry clears it, so the component shows the
  // code-fault fallback, and the cause is reported as the system fault it is.
  it("shows the code-fault fallback for a transport refusal and reports it as a system fault", async () => {
    const { r, diagnostics } = await failing(unreachable);
    expect(r.host.querySelector(`[data-component-error="${BOARD}"]`)).not.toBeNull();
    expect(r.host.querySelector("[data-read-unavailable]")).toBeNull();
    expect(diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
        fault: "system",
        repairId: "retry-after",
        params: expect.objectContaining({ slot: BOARD }),
      }),
    ]);
  });

  it("reports the system fault when the app's own Errored catches the read", async () => {
    const { r, diagnostics } = await failing(lost, true);
    expect(r.host.querySelector("#caught")?.textContent).toBe("offline");
    expect(r.host.querySelector("[data-read-unavailable]")).toBeNull();
    expect(diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
        fault: "system",
        params: expect.objectContaining({ slot: BOARD }),
      }),
    ]);
  });

  /** Runs the automatic retry's next tick: with no fallback left, the reads heal and the outage ends. */
  const nextTick = async () => {
    await vi.advanceTimersByTimeAsync(UNAVAILABLE_READ_RETRY_MS.at(-1)!);
    await settle();
  };

  it("reports an outage once, and again after the reads healed", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    try {
      const { r, diagnostics } = await failing(lost);
      // Still unreachable: Retry fails again without a second report.
      routerNow += ROUTER_UNTRACKED_MS;
      r.host.querySelector<HTMLButtonElement>("[data-read-unavailable] button")!.click();
      await settle();
      expect(r.host.querySelector("[data-read-unavailable]")).not.toBeNull();
      expect(diagnostics).toHaveLength(1);
      expect(anySlotFailing()).toBe(true);
      // The read answers and the reads heal: the outage ended.
      recover();
      r.host.querySelector<HTMLButtonElement>("[data-read-unavailable] button")!.click();
      await settle();
      expect(r.host.querySelector("[data-read-unavailable]")).toBeNull();
      await nextTick();
      // A new outage is reported again.
      answerFetch = async () => {
        throw lost();
      };
      routerNow += ROUTER_UNTRACKED_MS;
      r.setShow(false);
      await settle();
      r.setShow(true);
      await settle();
      expect(r.host.querySelector("[data-read-unavailable]")).not.toBeNull();
      expect(diagnostics.map((d) => d.code)).toEqual([
        "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
        "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps an outage reported once while another read of the component answers", async () => {
    const diagnostics: LoaderDiagnostic[] = [];
    onReport = (diagnostic) => diagnostics.push(diagnostic);
    // One instance's read never answers; the other's does, at every retry.
    answerFetch = async (fetched) => {
      if (fetched.endsWith(":bad")) throw lost();
      return fetched;
    };
    const r = await mount(twoBoards(), (nf) => rowsOf(nf, ["tasks"]));
    expect(r.host.querySelector(`[data-read-unavailable="${BOARD}"]`)).not.toBeNull();
    expect(r.host.textContent).toContain(":good");
    for (let retry = 0; retry < 3; retry += 1) {
      routerNow += ROUTER_UNTRACKED_MS;
      r.host.querySelector<HTMLButtonElement>("[data-read-unavailable] button")!.click();
      await settle();
    }
    expect(r.fetches.filter((fetched) => fetched.endsWith(":good")).length).toBeGreaterThan(1);
    expect(r.host.querySelector("[data-read-unavailable]")).not.toBeNull();
    expect(diagnostics.map((d) => d.code)).toEqual(["KST_SERVER_OPERATION_OUTCOME_UNKNOWN"]);
  });

  it("keeps an outage reported once while a retried read waits and another instance answers", async () => {
    const diagnostics: LoaderDiagnostic[] = [];
    onReport = (diagnostic) => diagnostics.push(diagnostic);
    let failBad: (() => void) | undefined;
    answerFetch = async (fetched) => {
      if (fetched.endsWith(":bad")) throw lost();
      return fetched;
    };
    const r = await mount(twoBoards(), (nf) => rowsOf(nf, ["tasks"]));
    expect(diagnostics).toHaveLength(1);
    // The retried bad read waits while the good one answers; then it fails again.
    answerFetch = (fetched) =>
      fetched.endsWith(":bad")
        ? new Promise((_resolve, reject) => (failBad = () => reject(lost())))
        : Promise.resolve(fetched);
    routerNow += ROUTER_UNTRACKED_MS;
    r.host.querySelector<HTMLButtonElement>("[data-read-unavailable] button")!.click();
    await settle();
    expect(failBad).toBeDefined();
    failBad!();
    await settle();
    expect(r.host.querySelector("[data-read-unavailable]")).not.toBeNull();
    expect(diagnostics).toHaveLength(1);
  });

  // As with stock Router, which marks a rejected entry stale: an authored Errored's reset alone
  // reads the failed query again, and it fetches.
  it("refetches a read that got no answer when an authored Errored's reset reads it again", async () => {
    answerFetch = async () => {
      throw lost();
    };
    const files = reader("one");
    const r = await mountUnderRouter({
      ...files,
      [MAIN]: files[MAIN]!.replace("untrack }", "untrack, Errored }").replace(
        "return <div>{show() ? <Board /> : null}</div>;",
        'return <div><Errored fallback={(e, reset) => <button id="retry" onClick={reset}>Try again</button>}>{show() ? <Board /> : null}</Errored></div>;',
      ),
    });
    const retry = r.host.querySelector<HTMLButtonElement>("#retry");
    expect(retry?.textContent).toBe("Try again");
    expect(r.fetches).toEqual(["sr-load:k"]);
    answerFetch = undefined;
    retry!.click();
    await settle();
    expect(r.host.querySelector("#retry")).toBeNull();
    expect(r.host.textContent).toBe("one:sr-load:k");
    expect(r.fetches).toEqual(["sr-load:k", "sr-load:k"]);
  });

  // The automatic retry also covers a read an app's own Errored caught: no Karst fallback shows it,
  // so it must not be left to a click, and the page's notice about it must heal.
  it("retries by itself a read an app Errored caught, and reports the reads healed once it answers", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    let healed = 0;
    setUnavailableReadsHealed(() => (healed += 1));
    try {
      const { r, diagnostics } = await failing(lost, true);
      expect(r.host.querySelector("#caught")).not.toBeNull();
      expect(anySlotFailing()).toBe(true);
      const fetchesAt = r.fetches.length;
      // Still unreachable: the retry reads again and fails again, without a second report.
      routerNow += ROUTER_UNTRACKED_MS;
      await vi.advanceTimersByTimeAsync(UNAVAILABLE_READ_RETRY_MS[0]);
      await settle();
      expect(r.fetches.length).toBe(fetchesAt + 1);
      expect(r.host.querySelector("#caught")).not.toBeNull();
      expect(diagnostics).toHaveLength(1);
      recover();
      await vi.advanceTimersByTimeAsync(UNAVAILABLE_READ_RETRY_MS[1]);
      await settle();
      expect(r.host.querySelector("#caught")).toBeNull();
      expect(r.host.textContent).toMatch(/^one:.*:k$/u);
      expect(anySlotFailing()).toBe(false);
      expect(healed).toBe(0);
      // The tick after the retry that recovered finds no failed read.
      await vi.advanceTimersByTimeAsync(UNAVAILABLE_READ_RETRY_MS[2]);
      expect(healed).toBe(1);
    } finally {
      setUnavailableReadsHealed(() => {});
      vi.useRealTimers();
    }
  });

  // The retry's request waits past the next tick (the transport tries again for seconds): the read
  // is pending, not answered, so the outage goes on and its next failure is no new report.
  it("keeps the outage of an app-caught read while its retry waits past the next tick: one report and no heal until it answers", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    let healed = 0;
    setUnavailableReadsHealed(() => (healed += 1));
    try {
      const { r, diagnostics } = await failing(lost, true);
      const waiting: ((error: Error) => void)[] = [];
      answerFetch = () =>
        new Promise<string>((_, reject) => {
          waiting.push(reject);
        });
      routerNow += ROUTER_UNTRACKED_MS;
      await vi.advanceTimersByTimeAsync(UNAVAILABLE_READ_RETRY_MS[0]);
      await settle();
      expect(waiting).toHaveLength(1);
      // The next tick finds the retry still waiting.
      await vi.advanceTimersByTimeAsync(UNAVAILABLE_READ_RETRY_MS[1]);
      await settle();
      expect(healed).toBe(0);
      for (const fail of waiting.splice(0)) fail(lost());
      await settle();
      expect(r.host.querySelector("#caught")).not.toBeNull();
      expect(diagnostics).toHaveLength(1);
      recover();
      await vi.advanceTimersByTimeAsync(UNAVAILABLE_READ_RETRY_MS[2]);
      await settle();
      expect(r.host.querySelector("#caught")).toBeNull();
      expect(healed).toBe(0);
      await vi.advanceTimersByTimeAsync(UNAVAILABLE_READ_RETRY_MS[3]);
      expect(healed).toBe(1);
      expect(diagnostics).toHaveLength(1);
    } finally {
      setUnavailableReadsHealed(() => {});
      vi.useRealTimers();
    }
  });

  // A read revalidation cannot reach (read untracked, as a loader or a handler calls a query) is
  // still failed after a retry: it leaves the automatic retry, which stops instead of revalidating
  // the page every 30 s for as long as it stays mounted.
  it("stops retrying an app-caught read that a retry does not read again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    let retries = 0;
    setUnavailableReadRefresh(() => {
      retries += 1;
      revalidateRouterQueries();
    });
    try {
      const diagnostics: LoaderDiagnostic[] = [];
      onReport = (diagnostic) => diagnostics.push(diagnostic);
      answerFetch = async () => {
        throw lost();
      };
      const files = unreachableReader(true);
      const r = await mount(
        {
          ...files,
          [MAIN]: files[MAIN]!.replace(
            'createMemo(() => tasks("k"))',
            'createMemo(() => untrack(() => tasks("k")))',
          ),
        },
        (nf) => rowsOf(nf, ["tasks"]),
      );
      expect(r.host.querySelector("#caught")).not.toBeNull();
      expect(diagnostics).toHaveLength(1);
      for (const wait of UNAVAILABLE_READ_RETRY_MS) await vi.advanceTimersByTimeAsync(wait);
      await vi.advanceTimersByTimeAsync(5 * UNAVAILABLE_READ_RETRY_MS[4]);
      // One retry found it, and the tick after it found it not read again.
      expect(retries).toBe(1);
      expect(r.host.querySelector("#caught")).not.toBeNull();
      expect(anySlotFailing()).toBe(true);
      expect(diagnostics).toHaveLength(1);
    } finally {
      setUnavailableReadRefresh(revalidateRouterQueries);
      vi.useRealTimers();
    }
  });

  it("stops retrying an app-caught read whose component left the page", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    let retries = 0;
    setUnavailableReadRefresh(() => {
      retries += 1;
      revalidateRouterQueries();
    });
    try {
      const { r } = await failing(lost, true);
      r.setShow(false);
      await settle();
      expect(anySlotFailing()).toBe(false);
      for (const wait of UNAVAILABLE_READ_RETRY_MS) await vi.advanceTimersByTimeAsync(wait);
      expect(retries).toBe(0);
    } finally {
      setUnavailableReadRefresh(revalidateRouterQueries);
      vi.useRealTimers();
    }
  });

  it("ends an outage the app's own Errored caught once another component's read answers with none failing", async () => {
    const diagnostics: LoaderDiagnostic[] = [];
    onReport = (diagnostic) => diagnostics.push(diagnostic);
    const failLoads = async (fetched: string) => {
      if (fetched.includes("load")) throw lost();
      return fetched;
    };
    answerFetch = failLoads;
    // Side, another component, reads `count()` and stays on the page.
    const files = unreachableReader(true);
    const withSide = {
      ...files,
      [MAIN]: files[MAIN]!.replace(
        "export default function App() { return <div>{show() ? <Board /> : null}</div>; }",
        "function Side() { const c = createMemo(() => count()); return <i>{c()}</i>; } " +
          "export default function App() { return <div>{show() ? <Board /> : null}<Side /></div>; }",
      ),
    };
    const r = await mount(withSide, (nf) => rowsOf(nf, ["tasks", "count"]));
    expect(r.host.querySelector("#caught")).not.toBeNull();
    expect(diagnostics).toHaveLength(1);
    // Board leaves the page; Side's read answers again with nothing failing: the outage ended.
    r.setShow(false);
    await settle();
    routerNow += ROUTER_UNTRACKED_MS;
    revalidateQueries("count");
    await settle();
    // A new outage of Board is reported again.
    routerNow += ROUTER_UNTRACKED_MS;
    r.setShow(true);
    await settle();
    expect(r.host.querySelector("#caught")).not.toBeNull();
    expect(diagnostics).toHaveLength(2);
  });

  it("reports a new outage for a component that left the page during the last one", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    try {
      const { r, diagnostics } = await failing(lost);
      r.setShow(false);
      await settle();
      // No fallback is left: the reads heal and the outage ends.
      await nextTick();
      recover();
      answerFetch = async () => {
        throw lost();
      };
      routerNow += ROUTER_UNTRACKED_MS;
      r.setShow(true);
      await settle();
      expect(r.host.querySelector("[data-read-unavailable]")).not.toBeNull();
      expect(diagnostics).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends the outage when the browser comes back online after the fallbacks left the page", async () => {
    const { r, diagnostics } = await failing(lost);
    r.setShow(false);
    await settle();
    window.dispatchEvent(new Event("online"));
    routerNow += ROUTER_UNTRACKED_MS;
    r.setShow(true);
    await settle();
    expect(r.host.querySelector("[data-read-unavailable]")).not.toBeNull();
    expect(diagnostics).toHaveLength(2);
  });

  // A read whose request never answers stays pending until the transport gives up; meanwhile its
  // fallback stays registered, so Retry and the timer still fetch again. The transport aborts a try
  // unanswered for 15 s and tries again (R4, BUGS #6515), so once the server answers the read
  // shows the rows instead of waiting on the stalled request for good.
  it("keeps Retry fetching while a retried read still waits, and shows the rows once the stalled request's deadline passes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    let healed = 0;
    setUnavailableReadsHealed(() => (healed += 1));
    try {
      const { r } = await failing(lost);
      // Each read goes through the client transport, as `bindQuery` sends it in a page.
      let serverAnswers = false;
      answerFetch = async (fetched) => {
        const transport = createHttpInvocationTransport({
          fetch: (_url, init) =>
            serverAnswers
              ? Promise.resolve(
                  new Response(JSON.stringify(fetched), {
                    headers: {
                      "x-server-function-format": "8",
                      "x-karst-invocation-id": "inv:read",
                    },
                  }),
                )
              : new Promise((_resolve, reject) =>
                  init.signal!.addEventListener("abort", () => reject(init.signal!.reason)),
                ),
        });
        const accepted = await transport.acceptServerReference!({
          serverReferenceId: "tasks",
          transport: "query",
          args: [],
          signal: new AbortController().signal,
        });
        if (!accepted.ok)
          throw new ClientExecutionError(
            accepted.code,
            accepted.message,
            accepted.fault,
            accepted.repair.params as Record<string, string>,
            accepted.repair.id,
          );
        const settled = await accepted.settlement;
        if (settled.status !== "succeeded") throw new Error("the read's answer failed");
        return settled.result as string;
      };
      routerNow += ROUTER_UNTRACKED_MS;
      r.host.querySelector<HTMLButtonElement>("[data-read-unavailable] button")!.click();
      await settle();
      await vi.advanceTimersByTimeAsync(UNAVAILABLE_READ_RETRY_MS[0]);
      await settle();
      expect(healed).toBe(0);
      const fetchesAt = r.fetches.length;
      routerNow += ROUTER_UNTRACKED_MS;
      r.host.querySelector<HTMLButtonElement>("[data-read-unavailable] button")!.click();
      await settle();
      expect(r.fetches.length).toBeGreaterThan(fetchesAt);
      expect(healed).toBe(0);
      // The server answers again; the requests already sent stay stalled until their deadline.
      serverAnswers = true;
      await vi.advanceTimersByTimeAsync(10_000);
      await settle();
      expect(r.host.textContent).not.toMatch(/^one:.*:k$/u);
      await vi.advanceTimersByTimeAsync(6_000);
      await settle();
      expect(r.host.querySelector("[data-read-unavailable]")).toBeNull();
      expect(r.host.textContent).toMatch(/^one:.*:k$/u);
    } finally {
      setUnavailableReadsHealed(() => {});
      vi.useRealTimers();
    }
  });

  it("retries when the browser comes back online", async () => {
    const { r } = await failing(lost);
    expect(r.host.querySelector("[data-read-unavailable]")).not.toBeNull();
    recover();
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(r.host.querySelector("[data-read-unavailable]")).toBeNull();
    expect(r.host.textContent).toMatch(/^one:.*:k$/u);
  });

  it("retries by itself after a delay, longer after each failed retry, then reports the reads healed", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    let healed = 0;
    setUnavailableReadsHealed(() => (healed += 1));
    try {
      const { r, diagnostics } = await failing(lost);
      const fetchesAt = r.fetches.length;
      routerNow += ROUTER_UNTRACKED_MS;
      await vi.advanceTimersByTimeAsync(UNAVAILABLE_READ_RETRY_MS[0]);
      await settle();
      // Still unreachable: the retry fetched, failed and shows the fallback again.
      expect(r.fetches.length).toBe(fetchesAt + 1);
      expect(r.host.querySelector("[data-read-unavailable]")).not.toBeNull();
      // One report for the outage.
      expect(diagnostics).toHaveLength(1);
      recover();
      // The second wait is longer than the first.
      await vi.advanceTimersByTimeAsync(UNAVAILABLE_READ_RETRY_MS[0]);
      await settle();
      expect(r.host.querySelector("[data-read-unavailable]")).not.toBeNull();
      await vi.advanceTimersByTimeAsync(UNAVAILABLE_READ_RETRY_MS[1]);
      await settle();
      expect(r.host.querySelector("[data-read-unavailable]")).toBeNull();
      expect(r.host.textContent).toMatch(/^one:.*:k$/u);
      expect(healed).toBe(0);
      // The tick after the retry that recovered finds no failed read shown.
      await vi.advanceTimersByTimeAsync(UNAVAILABLE_READ_RETRY_MS[2]);
      expect(healed).toBe(1);
    } finally {
      setUnavailableReadsHealed(() => {});
      vi.useRealTimers();
    }
  });
});
