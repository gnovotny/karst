// @vitest-environment jsdom
import { evaluateReportParams } from "@karst/client-runtime/image";
import { nativeRouterNotFoundV1 } from "@karst/client-runtime/image-shared";
import { describe, expect, it, vi } from "vitest";
import type { QueryRefreshEvent, SolidServerFunctionClientAdapter } from "@karst/client-runtime";
import * as solid from "solid-js";
import * as web from "@solidjs/web";
import { nfStatementLinesV1, normalizeProjectModules } from "@karst/nf-transform";
import { applyNfOperationsV1 } from "@karst/nf-transform/nf-operations";
import {
  defineInterpretedSlots,
  endLocalCandidateV1,
  interpretedGraphOf,
  runningUnitV1,
  previewInterpretedCandidate,
  previewLocalCandidateV1,
  retireInterpreterInstance,
  revertClientPreview,
  runningInterpretedRecord,
  type ClientStore,
} from "@karst/client-runtime/application-client";
import {
  installInterpreterInstance,
  type ClientInterpreterStateReset,
} from "@karst/client-runtime/shared-client-adapter";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import {
  interpretedSlotPorts,
  type InterpretedSlotPorts,
  type InterpretedSlotSuccessor,
} from "@karst/client-runtime/interpreted-slot-successor";
import { createServerIdentityCell } from "../../client-runtime/src/image/server-identities";
import { installedPageObservation } from "@karst/client-runtime/page-observation";
import { entryIsDefined, installClientExecution } from "../../client-runtime/src/image/install";
import { createPatchLoader, applyReservedPatch } from "../../client-runtime/src/image/patch-loader";
import { registryForStore } from "../../client-runtime/src/image/registry";
import { beginPatch } from "../../client-runtime/src/image/patch-transaction";
import {
  admitPatchManifest,
  authoredSiteOperationPairsV1,
  nativeServerReferenceIdOf,
  nativeCallableKeyOf,
  certifiedSourceTargetV1,
  currentClientApplicationPlanV1,
  emptyRuntimeSignalPlanV1,
  asReleaseImageId,
  clientDataUrl,
  clientModuleUrl,
  nfRecordIdOf,
  moduleScopeBindingName,
  APPLICATION_NAVIGATE_EVENT,
  ROUTER_NAVIGATION_PROBES_KEY,
  routerNavigationPendingV1,
  moduleScopeSlot,
  type InterpreterRecordCorrespondenceV1,
  type NativeServerIdentitiesV1,
  type NfRecordId,
  type NfUnitId,
  type ReleaseImageId,
  type SlotId,
} from "@karst/atlas";
import { prepareApplicationClient } from "../src/compile/application-interpreter";
import type {
  AdmittedServerOperationStub,
  EmitRevisionInput,
  NativeRouterQueryStub,
} from "../src/compile/contracts";
import { clientInputForRevision } from "../src/compile/client-input";
import type { PreparedNfRecord } from "@karst/nf-interpreter";
import { initializationSiteOf } from "@karst/nf-interpreter/evaluator";
import {
  decodeNfRecordV1,
  decodeNfUnitV1,
  encodeNfRecordV1,
  moduleStatements,
  nodeAtPath,
  type NormNode,
  type SharedHostBinding,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import { Attr, Element as JsxElement, RouterServerQueryDecl } from "@karst/nf-core/nodes";
import { createErrorBoundary } from "solid-js/internal";
import { withLiveRefresh } from "../../karst/src/exports/reactive-data/live-refresh";
import { LIVE_QUERY_PROVIDER_SYMBOL } from "../../client-runtime/src/image/live-query-refresh";
import {
  beginNativeRouterQueryBindings,
  installRouterRevalidate,
  managedLiveQueryCoordinatorFor,
  nativeRouterQueryBinderFor,
} from "../../client-runtime/src/image/managed-query-read";
import * as nativeRouter from "@solidjs/router";
import { revalidate } from "@solidjs/router";
import { interpretedClientTransportOfLaneInputV1 } from "../src/compile/interpreted-client-transport";
import type { InterpretedClientTransportV1 } from "../src/compile/interpreted-client-transport";

// A page that links Router installs its `revalidate` before roots run; a query commit whose
// source changed revalidates its key through it.
installRouterRevalidate(revalidate);

/** A native query use: the stub's fields plus the identities its release serves it under. */
type QueryUseRow = Readonly<{
  queryId: string;
  querySiteId: string;
  routerKey: string;
  queryVersion: string;
  sourceServerReferenceId: string;
}> &
  Readonly<Record<string, unknown>>;

/** A query stub as the compiler issues it: it names its source by callable key only. */
function issuedQueryStub(row: QueryUseRow): NativeRouterQueryStub {
  const { queryVersion: _version, sourceServerReferenceId, ...stub } = row;
  return { ...stub, sourceCallableKey: keyOf(sourceServerReferenceId) } as NativeRouterQueryStub;
}

/** A plain operation stub as the compiler issues it: its callable key only. */
function issuedOperationStub(name: string): AdmittedServerOperationStub {
  return {
    callableKey: `key:${name}`,
    emittedName: `_$${name}`,
    binding: { callableKey: `key:${name}` },
  };
}

/**
 * The release table a compile input carries beside its stubs (`nativeServerIdentities`): each
 * query use's version and source reference, and each named operation's reference under
 * `issuedOperationStub`'s callable key.
 */
function identitiesOf(
  queries: readonly QueryUseRow[],
  operations: readonly (readonly [name: string, serverReferenceId: string])[] = [],
): NativeServerIdentitiesV1 {
  const callables = new Map<string, string>([
    ...queries.map(
      (row) => [keyOf(row.sourceServerReferenceId), row.sourceServerReferenceId] as const,
    ),
    ...operations.map(([name, serverReferenceId]) => [`key:${name}`, serverReferenceId] as const),
  ]);
  return Object.freeze({
    revision: 2,
    callables: [...callables]
      .map(([callableKey, serverReferenceId]) => ({ callableKey, serverReferenceId }))
      .sort((left, right) => (left.callableKey < right.callableKey ? -1 : 1)),
    actions: [],
    queries: queries
      .map((row) => ({
        queryId: row.queryId,
        queryVersion: row.queryVersion,
        sourceServerReferenceId: row.sourceServerReferenceId,
        routerKey: row.routerKey,
        declarationId: row.querySiteId,
      }))
      .sort((left, right) => (left.queryId < right.queryId ? -1 : 1)),
    routes: [],
    optimisticMappings: [],
  });
}

/** The source key this file's stubs and tables name a server reference by. */
const keyOf = (serverReferenceId: string) => `key:${serverReferenceId}`;
/** The server reference `keyOf` names. */
const referenceOf = (callableKey: string) => callableKey.slice("key:".length);

/**
 * A release table: each reference served under `keyOf`, with the release's queries and managed
 * actions. The interpreted ports translate linked records through it (`interpretedSlotPorts`).
 */
function releaseTable(
  references: Iterable<string>,
  queries: NativeServerIdentitiesV1["queries"] = [],
  actions: NativeServerIdentitiesV1["actions"] = [],
): NativeServerIdentitiesV1 {
  return Object.freeze({
    revision: 2,
    callables: [...new Set(references)]
      .map((serverReferenceId) => ({ callableKey: keyOf(serverReferenceId), serverReferenceId }))
      .sort((left, right) => (left.callableKey < right.callableKey ? -1 : 1)),
    actions: [...actions].sort((left, right) =>
      left.actionProjectionId < right.actionProjectionId ? -1 : 1,
    ),
    queries: [...queries].sort((left, right) => (left.queryId < right.queryId ? -1 : 1)),
    routes: [],
    optimisticMappings: [],
  });
}

/** Each issued record's release table, by record id: a patch delivering the record carries it. */
const issuedIdentities = new Map<NfRecordId, NativeServerIdentitiesV1>();

/** The table of the release that issued `prepared`, read from its linked units' records. */
function recordIdentities(prepared: PreparedNfRecord): NativeServerIdentitiesV1 {
  const references: string[] = [];
  const queries = new Map<string, NativeServerIdentitiesV1["queries"][number]>();
  const actions = new Map<string, NativeServerIdentitiesV1["actions"][number]>();
  for (const { unit } of delivered(prepared).units.values()) {
    for (const row of unit.operations) references.push(row.binding.serverReferenceId);
    for (const row of unit.crossHost) {
      if (row.call.kind === "operation") references.push(row.call.serverReferenceId);
    }
    for (const row of unit.queries) {
      references.push(row.sourceServerReferenceId);
      queries.set(row.queryId, {
        queryId: row.queryId,
        queryVersion: row.queryVersion,
        sourceServerReferenceId: row.sourceServerReferenceId,
        routerKey: row.routerKey,
        declarationId: row.querySiteId,
      });
    }
    for (const row of unit.actions) {
      references.push(row.binding.serverReferenceId);
      actions.set(row.binding.actionProjectionId, row.binding);
    }
  }
  return releaseTable(references, [...queries.values()], [...actions.values()]);
}

/**
 * Record `prepared`'s release as a body edit of `original`'s callable: the edited reference is
 * served under the original's callable key, as `nativeCallableKeyOf` keeps it across a body edit.
 */
function asBodyEdit(prepared: PreparedNfRecord, original: string, edited: string): void {
  const table = issuedIdentities.get(prepared.id)!;
  issuedIdentities.set(
    prepared.id,
    Object.freeze({
      ...table,
      callables: table.callables
        .map((row) =>
          row.serverReferenceId === edited ? { ...row, callableKey: keyOf(original) } : row,
        )
        .sort((left, right) => (left.callableKey < right.callableKey ? -1 : 1)),
    }),
  );
}

/** A client identity cell holding the release table that issued `prepared`. */
const identityCellOf = (prepared: PreparedNfRecord) =>
  createServerIdentityCell(issuedIdentities.get(prepared.id));

const native = Object.freeze({ ...web, ...solid });
const defaults = {
  defaultExecutor: { client: "interpreter", server: "interpreter" },
  interpreterProfile: "relaxed",
} as const;
const vehicle = { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true };
const projectId = `npr2_b3:${"a".repeat(32)}` as const;
const libraryHash = `b3:${"1".repeat(32)}`;
type Files = Readonly<Record<string, string>>;

/** One issued NF record: the producer's single cold preparation, with transport rows and sites. */
async function issued(
  files: Files,
  options: { readonly seq?: number; readonly transport?: Partial<EmitRevisionInput> } = {},
) {
  const project = await normalizeProjectModules(
    Object.entries(files).map(([path, source]) => ({ path, source })),
    vehicle,
  );
  const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
    sessionId: "application",
    walEpoch: "epoch",
    seq: options.seq ?? 0,
    projectId,
  });
  const transport = {
    declarations: [],
    recordNames: new Map(),
    fileRemaps: new Map(),
    authoredSiteRoster: roster,
    ...options.transport,
  } as unknown as InterpretedClientTransportV1;
  const prepared = prepareApplicationClient({
    project,
    defaults,
    ssr: false,
    entry: "app/main.tsx#App",
    transport,
    installedLibraryIdOf: () => libraryHash,
  });
  if (prepared === undefined) throw new Error("NF record absent");
  issuedIdentities.set(prepared.id, recordIdentities(prepared));
  return { project, roster, prepared };
}
/** What the exchange delivers: the record and every unit, decoded once from their canonical bytes. */
function delivered(prepared: PreparedNfRecord) {
  return {
    recordId: prepared.id,
    record: decodeNfRecordV1(prepared.recordBytes, { verify: "issuer" }, prepared.recordParts),
    units: new Map(
      [...prepared.units.values()].map((row) => [
        row.id,
        decodeNfUnitV1(row.bytes, { verify: "issuer" }),
      ]),
    ),
  };
}
const noRef = (): never => {
  throw new Error("unexpected ESM slot read");
};
const importNative = async (binding: SharedHostBinding) => {
  if (binding.specifier !== "solid-js" && binding.specifier !== "@solidjs/web")
    throw new Error(`unexpected library ${binding.specifier}`);
  return native;
};
async function install(
  prepared: PreparedNfRecord,
  store: ClientStore,
  input: {
    readonly ref?: (slot: SlotId) => (props: unknown) => unknown;
    readonly importLibrary?: (
      binding: SharedHostBinding,
    ) => Promise<Readonly<Record<string, unknown>>>;
    readonly correspondence?: InterpreterRecordCorrespondenceV1 | null;
    readonly library?: Readonly<Record<string, unknown>>;
  } = {},
) {
  return installInterpreterInstance({
    kind: "application",
    ...delivered(prepared),
    library: input.library ?? native,
    importLibrary: input.importLibrary ?? importNative,
    store,
    ref: input.ref ?? noRef,
    ...(input.correspondence === undefined ? {} : { correspondence: input.correspondence }),
  });
}
/** The issuer's accepted-step evidence between two records, with no pins or breaks. */
const accepted = (
  previous: PreparedNfRecord,
  next: PreparedNfRecord,
): InterpreterRecordCorrespondenceV1 => ({
  previous: previous.id,
  next: next.id,
  step: "accepted",
  breaks: [],
});
/** The error `run` throws or rejects with. */
const refusalOfAsync = async (run: () => unknown): Promise<unknown> => {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("expected a refusal");
};
/** An interpreted module whose native query declaration is wrapped in `withLiveRefresh`, issued once per `prefix`. */
const liveIssued = new Map<string, ReturnType<typeof issued>>();
const liveRecord = (prefix = "") => {
  const held = liveIssued.get(prefix);
  if (held !== undefined) return held;
  const use: QueryUseRow = {
    ownerSlot: "app/main.tsx#<module-scope>",
    emittedName: "_$q",
    publicQueryEmittedName: "_$qPublic",
    querySiteId: "site-q",
    queryId: "query-q",
    queryVersion: "v1",
    sourceServerReferenceId: "sr-load",
    routerKey: "q",
    contract: { arguments: { kind: "none" }, result: { kind: "string" } },
  };
  const program = issued(
    {
      "app/server.ts": `"use server"; export async function load(key: string): Promise<string> { return key; }`,
      "app/main.tsx": `${prefix}import { query } from "@solidjs/router"; import { withLiveRefresh } from "karst/reactive-data"; import { load } from "./server"; const q = withLiveRefresh(query(load, "q"), { pollIntervalMs: 1000 }); export default function App() { return <p>{q.key}</p>; }`,
    },
    {
      transport: {
        declarations: [
          {
            def: "app/main.tsx#<module-scope>",
            nativeRouterQueryUses: [issuedQueryStub(use)],
          },
        ],
        fileRemaps: new Map([["app/main.tsx", new Map([["q", "_$qPublic"]])]]),
        nativeServerIdentities: identitiesOf([use]),
      } as unknown as Partial<EmitRevisionInput>,
    },
  );
  liveIssued.set(prefix, program);
  return program;
};
/** A refusal raised under Solid can arrive wrapped by its status error; its cause is the coded error. */
const causeOf = (error: unknown): unknown => (error as { cause?: unknown }).cause ?? error;
/**
 * Install the live record and render its App under an error boundary, returning the refusal it
 * caught: an uncaught initialization refusal in `render` leaves Solid failing the file's later cases.
 */
async function initializeLive(
  prepared: PreparedNfRecord,
  store: ReturnType<typeof installClientExecution>,
  namespace: Readonly<Record<string, unknown>>,
  ports: InterpretedSlotPorts,
  units?: Map<NfUnitId, ReturnType<typeof decodeNfUnitV1>>,
): Promise<unknown> {
  const base = delivered(prepared);
  const cold = await installInterpreterInstance({
    kind: "application",
    recordId: base.recordId,
    record: base.record,
    units: units ?? base.units,
    library: liveServerLibrary,
    importLibrary: async () => namespace,
    store: store._$clientStore!,
    ref: store._$ref,
  });
  // As boot does: linked records reach the binders translated through the release's table.
  defineInterpretedSlots(
    cold.successor,
    store,
    interpretedSlotPorts(ports, issuedIdentities.get(prepared.id)),
  );
  let caught: unknown;
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = web.render(
    () =>
      createErrorBoundary(
        () => store._$ref("app/main.tsx#App" as SlotId)({}),
        (error) => {
          caught = error();
          return "refused";
        },
      ) as unknown as Element,
    host,
  );
  solid.flush();
  dispose();
  host.remove();
  return caught;
}
/**
 * A Router `query` recording each query it builds (`inner`), and the real `withLiveRefresh`
 * recording each query it wraps (`provided`): the interpreted declaration's transport query
 * (`createTransportQuery`) over the built one, which a live registration takes as its provider
 * query. Every library shares the fixture's one installed id.
 */
const liveLibrary = (inner: unknown[], provided: unknown[] = []) => ({
  query: (source: (...args: unknown[]) => unknown, key: string) => {
    const query = Object.assign((...args: unknown[]) => source(...args), {
      key,
      keyFor: () => key,
    });
    inner.push(query);
    return query;
  },
  withLiveRefresh: (...args: Parameters<typeof withLiveRefresh>) => {
    provided.push(args[0]);
    return withLiveRefresh(...args);
  },
});
const liveServerLibrary = {
  ...native,
  _$createGeneratedSolidServerReference: (
    id: string,
    _transport: string,
    invoke: (...args: unknown[]) => unknown,
  ) => Object.assign((...args: unknown[]) => invoke(...args), { id }),
};
/** Install the live record and render its App; module initialization runs here. */
async function mountLive(
  prepared: PreparedNfRecord,
  store: ReturnType<typeof installClientExecution>,
  namespace: Readonly<Record<string, unknown>>,
  ports: InterpretedSlotPorts,
) {
  const base = delivered(prepared);
  const cold = await installInterpreterInstance({
    kind: "application",
    recordId: base.recordId,
    record: base.record,
    units: base.units,
    library: liveServerLibrary,
    importLibrary: async () => namespace,
    store: store._$clientStore!,
    ref: store._$ref,
  });
  // As boot does: linked records reach the binders translated through the release's table.
  defineInterpretedSlots(
    cold.successor,
    store,
    interpretedSlotPorts(ports, issuedIdentities.get(prepared.id)),
  );
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = web.render(() => store._$ref("app/main.tsx#App" as SlotId)({}) as Element, host);
  return {
    host,
    dispose: () => {
      dispose();
      host.remove();
    },
  };
}
/** Binders that refuse: a record without cross-host rows never calls them. */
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
/** A live client's slot table for a cold open without a store registry. */
function slotTable() {
  const bodies = new Map<SlotId, unknown>();
  return {
    bodies,
    client: {
      _$define: (slot: SlotId, body: unknown) => {
        bodies.set(slot, body);
      },
    },
  };
}
const scopeOf = (bodies: ReadonlyMap<SlotId, unknown>, path: string) =>
  (bodies.get(moduleScopeSlot(path)) as () => Readonly<Record<string, unknown>>)();
function patchManifest(
  imageId: ReleaseImageId,
  predecessorImageId: ReleaseImageId,
  recordId: NfRecordId,
  esm: readonly { readonly slot: string; readonly hash: string }[] = [],
  serverIdentities = issuedIdentities.get(recordId),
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
    entry: "app/main.tsx#App",
    ecosystemTouched: [],
    removed: [],
    deltas: esm.map((row) => ({ slot: row.slot, url: clientModuleUrl(row.hash), hash: row.hash })),
    sourceTarget,
    interpreted: { record: { url: clientDataUrl(recordId), hash: recordId } },
    ...(serverIdentities === undefined ? {} : { serverIdentities }),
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
/** The loader's slot keys after a cold open of `successor`. */
const slotKeysOf = (successor: InterpretedSlotSuccessor) =>
  new Map<SlotId, string>([...successor.slots].map(([slot, row]) => [slot, row.key]));
const imageA = asReleaseImageId(`b3:${"a".repeat(32)}`);
const imageB = asReleaseImageId(`b3:${"b".repeat(32)}`);
const imageC = asReleaseImageId(`b3:${"c".repeat(32)}`);

describe("application graph read and activation lifetime", () => {
  it("keeps module data live, exposes closures, charges reads and refuses retired handles", async () => {
    const { prepared } = await issued({
      "app/main.tsx":
        "const box = { n: 1 }; export function increment() { box.n += 1; return box.n; } export default function App() { return <p>{box.n}</p>; }",
    });
    let retire = () => {};
    const store = {
      routerNotFound: nativeRouterNotFoundV1,
      onDispose: (dispose: () => void) => {
        retire = dispose;
      },
    };
    const { successor } = await install(prepared, store);
    const { bodies, client } = slotTable();
    defineInterpretedSlots(successor, client, noPorts);
    expect([...bodies.keys()].sort()).toEqual(["app/main.tsx#<module-scope>", "app/main.tsx#App"]);
    const instance = interpretedGraphOf(store).handle;
    // An ESM reader sees the module-scope record: live module data and exposed closures.
    const box = scopeOf(bodies, "app/main.tsx")[moduleScopeBindingName("app/main.tsx", "box")];
    const increment = scopeOf(bodies, "app/main.tsx")[
      moduleScopeBindingName("app/main.tsx", "increment")
    ];
    expect(typeof increment).toBe("function");
    if (typeof increment !== "function") throw new Error("closure not exposed");
    expect(increment()).toBe(2);
    expect(instance.read("app/main.tsx", "box")).toBe(box);
    expect(box).toEqual({ n: 2 });
    solid.createRoot((dispose) => {
      const view = (bodies.get("app/main.tsx#App" as SlotId) as (props: unknown) => unknown)({});
      expect(typeof view === "function" ? view() : view).toBeInstanceOf(Element);
      dispose();
    });
    expect(instance.usage.filter((row) => row.phase === "initialization")).toEqual([
      { phase: "initialization", fuel: 10, allocation: 3 },
    ]);
    expect(instance.usage.filter((row) => row.phase === "render")).toEqual([
      { phase: "render", fuel: 5, allocation: 0 },
    ]);
    expect(() => instance.read("app/main.tsx", "absent")).toThrow(/unknown interpreter binding/);
    retire();
    expect(() => increment()).toThrow(/retired/);
    expect(() => instance.read("app/main.tsx", "box")).toThrow(/retired/);
  });

  it("links a default import to the target module's default declaration", async () => {
    const { prepared } = await issued({
      "app/page.tsx": "export default function Page() { return <p>page body</p>; }",
      "app/main.tsx":
        'import Shown from "./page"; export default function App() { return <main><Shown /></main>; }',
    });
    const { successor } = await install(prepared, { routerNotFound: nativeRouterNotFoundV1 });
    const { bodies, client } = slotTable();
    defineInterpretedSlots(successor, client, noPorts);
    solid.createRoot((dispose) => {
      const view = (bodies.get("app/main.tsx#App" as SlotId) as (props: unknown) => unknown)({});
      const element = (typeof view === "function" ? view() : view) as Element;
      expect(element.textContent).toBe("page body");
      dispose();
    });
  });

  it("a lazy(() => import()) factory loads its project module and renders as the compiled client does", async () => {
    const { prepared } = await issued({
      "app/heavy.tsx": "export function Heavy() { return <b>heavy</b>; }",
      "app/main.tsx":
        'import { lazy, Loading } from "solid-js";\n' +
        'const Heavy = lazy(() => import("./heavy"), { export: "Heavy" });\n' +
        "export default function App() { return <main><Loading fallback={<i>wait</i>}><Heavy /></Loading></main>; }",
    });
    const store = installClientExecution();
    const mounted = await mountLive(prepared, store, native, noPorts);
    try {
      solid.flush();
      // What `cross-chunk-bindings.test.ts` shows the compiled client render, before and after the load.
      expect(mounted.host.innerHTML).toBe("<main><i>wait</i></main>");
      await new Promise((resolve) => setTimeout(resolve, 0));
      solid.flush();
      expect(mounted.host.innerHTML).toBe("<main><b>heavy</b></main>");
    } finally {
      mounted.dispose();
      store.dispose();
    }
  });

  it("imports each installed library once and never replaces the running graph's installed exports", async () => {
    const { prepared } = await issued({
      "app/main.tsx":
        'import { createSignal } from "solid-js"; export default function App() { const [n] = createSignal(0); return <p>{n()}</p>; }',
    });
    expect(prepared.record.hostBindings.map((row) => row.installedLibraryId)).toEqual([
      libraryHash,
    ]);
    const imported: string[] = [];
    const store = { routerNotFound: nativeRouterNotFoundV1 };
    const first = await install(prepared, store, {
      importLibrary: async (binding) => {
        imported.push(binding.installedLibraryId);
        return native;
      },
    });
    defineInterpretedSlots(first.successor, slotTable().client, noPorts);
    const instance = interpretedGraphOf(store).handle;
    expect(instance.read("app/main.tsx", "createSignal")).toBe(solid.createSignal);
    // A successor in the same document resolves the library the graph installed; it imports nothing.
    const second = await install(prepared, store, {
      importLibrary: async (binding) => {
        imported.push(binding.installedLibraryId);
        return { createSignal: () => 0 };
      },
    });
    defineInterpretedSlots(second.successor, slotTable().client, noPorts);
    expect(imported).toEqual([libraryHash]);
    expect(instance.read("app/main.tsx", "createSignal")).toBe(solid.createSignal);
    instance.dispose();
    // A library without the bound export refuses before anything is admitted.
    await expect(
      install(
        prepared,
        { routerNotFound: nativeRouterNotFoundV1 },
        { importLibrary: async () => ({}) },
      ),
    ).rejects.toMatchObject({
      code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
      diagnostics: [
        expect.objectContaining({
          reason: "unsupported-external-binding",
          binding: "app/main.tsx#createSignal",
        }),
      ],
    });
  });

  /** The refusal reading `App` raises when module initialization gets `fuel`, with the project. */
  async function initializationRefusal(files: Record<string, string>, fuel: number) {
    const { project, prepared } = await issued(files);
    const record = decodeNfRecordV1(
      prepared.recordBytes,
      { verify: "issuer" },
      prepared.recordParts,
    );
    const bounded = {
      ...record,
      profile: {
        ...record.profile,
        relaxed: {
          ...record.profile.relaxed,
          activationResources: {
            fuel,
            allocation: 100000,
            deadlineMs: 5000,
            nfMetering: "deterministic" as const,
          },
        },
      },
    };
    const store = { routerNotFound: nativeRouterNotFoundV1 };
    const installed = await installInterpreterInstance({
      kind: "application",
      recordId: nfRecordIdOf(encodeNfRecordV1(bounded)),
      record: bounded,
      units: delivered(prepared).units,
      library: native,
      importLibrary: importNative,
      store,
      ref: noRef,
      correspondence: null,
    });
    defineInterpretedSlots(installed.successor, slotTable().client, noPorts);
    let refusal: unknown;
    try {
      interpretedGraphOf(store).handle.read("app/main.tsx", "App");
    } catch (error) {
      refusal = error;
    }
    interpretedGraphOf(store).handle.dispose();
    const site = initializationSiteOf(refusal);
    const file = project.files.find((row) => row.path === site?.modulePath);
    return {
      refusal,
      code: (refusal as { code?: unknown } | undefined)?.code,
      site,
      lines:
        file === undefined || site?.statement === undefined
          ? undefined
          : nfStatementLinesV1(file, site.statement),
    };
  }

  const ROWS_APP =
    'import { createSignal } from "solid-js"; import { rows } from "./rows"; export default function App() { const [count] = createSignal(0); return <ul>{rows.map(row => <li>{row}:{count()}</li>)}</ul>; }';

  it("exhausts a bounded activation with a finite coded KST_FUEL_EXHAUSTED that names its module statement", async () => {
    const refused = await initializationRefusal(
      {
        "app/rows.ts": [
          'export const label = "rows";',
          "",
          "export const rows = Array.from({ length: 1000 }, (_, i) => i);",
        ].join("\n"),
        "app/main.tsx": ROWS_APP,
      },
      30,
    );
    expect(refused).toMatchObject({
      code: "KST_FUEL_EXHAUSTED",
      site: { modulePath: "app/rows.ts", statement: 1 },
      lines: { first: 3, last: 3 },
    });
  });

  it("names the initializing statement when fuel runs out in a function another module declares", async () => {
    const refused = await initializationRefusal(
      {
        "app/lib.ts": [
          "export function make() {",
          "  const out = [];",
          "  for (let i = 0; i < 1000; i++) out.push(i);",
          "  return out;",
          "}",
        ].join("\n"),
        "app/rows.ts": [
          'import { make } from "./lib";',
          "",
          'export const label = "rows";',
          "",
          "export const rows = make();",
        ].join("\n"),
        "app/main.tsx": ROWS_APP,
      },
      200,
    );
    expect(refused).toMatchObject({
      code: "KST_FUEL_EXHAUSTED",
      site: { modulePath: "app/rows.ts", statement: 2 },
      lines: { first: 5, last: 5 },
    });
    // Boot's KST_CLIENT_REVISION_DELIVERY_REFUSED `evaluate` report carries the site; the node stays raw data.
    expect(evaluateReportParams(refused.refusal)).toEqual({
      causeCode: "KST_FUEL_EXHAUSTED",
      nfId: (refused.refusal as { nodeId: string }).nodeId,
      slot: "app/rows.ts#<module-scope>",
      statement: 2,
    });
  });

  it("names one statement among equal top-level statements", async () => {
    const step = "for (let i = 0; i < 40; i++) total += i;";
    const refused = await initializationRefusal(
      {
        "app/rows.ts": [
          "let total = 0;",
          step,
          step,
          step,
          step,
          "export const rows = [total];",
        ].join("\n"),
        "app/main.tsx": ROWS_APP,
      },
      // Enough for two of the equal loops, not the third.
      1000,
    );
    expect(refused).toMatchObject({
      code: "KST_FUEL_EXHAUSTED",
      site: { modulePath: "app/rows.ts", statement: 3 },
      lines: { first: 4, last: 4 },
    });
  });

  it("installs from the record and units alone: no link, relink, encode or id hash", async () => {
    const { prepared } = await issued({
      "app/main.tsx":
        'import { createSignal } from "solid-js"; export default function App() { const [n] = createSignal(0); return <p>{n()}</p>; }',
    });
    const input = delivered(prepared);
    const counts = new Map<string, number>();
    const spans = new Map<string, number>();
    (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
      count: (name: string) => {
        counts.set(name, (counts.get(name) ?? 0) + 1);
      },
      span: (name: string) => {
        spans.set(name, (spans.get(name) ?? 0) + 1);
      },
      mark: () => {},
    };
    let successor: InterpretedSlotSuccessor;
    try {
      ({ successor } = await installInterpreterInstance({
        kind: "application",
        ...input,
        library: native,
        importLibrary: importNative,
        store: { routerNotFound: nativeRouterNotFoundV1 },
        ref: noRef,
      }));
      defineInterpretedSlots(successor, slotTable().client, noPorts);
    } finally {
      delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
    }
    expect(counts.get("client-runtime.interpreted-install.units")).toBe(1);
    expect(spans.get("client-runtime.interpreted-prepare")).toBe(1);
    for (const span of ["nf.prepare-cold", "nf.prepare-cold.record"])
      expect(spans.get(span)).toBeUndefined();
    for (const count of [
      "nf.prepare-cold.modules",
      "nf.unit-encode.bytes",
      "nf.record-encode.bytes",
      "program.nf-unit-id.bytes",
      "program.nf-record-id.bytes",
    ])
      expect(counts.get(count)).toBeUndefined();
    expect(successor!.recordId).toBe(prepared.id);
  });

  it("resolves ESM components through their slots and ESM values through their module-scope records", async () => {
    const { prepared } = await issued({
      "app/native.tsx":
        '"use esm"; export function Panel(props: { title: string }) { return <p>{props.title}</p>; } export const live = { value: 4 };',
      "app/main.tsx":
        'import { Panel, live } from "./native"; export default function App() { return <Panel title={String(live.value)}/>; }',
    });
    const store = installClientExecution();
    const live = { value: 4 };
    store._$define("app/native.tsx#Panel" as SlotId, (props: { title: string }) => {
      const p = document.createElement("p");
      p.title = props.title;
      return p;
    });
    store._$define(moduleScopeSlot("app/native.tsx"), () => ({
      [moduleScopeBindingName("app/native.tsx", "live")]: live,
    }));
    const { successor } = await install(prepared, store._$clientStore!, {
      ref: store._$ref,
    });
    defineInterpretedSlots(successor, store, noPorts);
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(
      () => store._$ref("app/main.tsx#App" as SlotId)({}) as Element,
      host,
    );
    try {
      expect(host.querySelector("p")!.title).toBe("4");
      expect(interpretedGraphOf(store._$clientStore!).handle.read("app/main.tsx", "live")).toBe(
        live,
      );
    } finally {
      dispose();
      store.dispose();
      host.remove();
    }
  });
});

const SOURCE =
  'import { createSignal, useContext } from "solid-js"; export default function App(props: { context: unknown }) { const [count, setCount] = createSignal(0); return <section><p title="before">{useContext(props.context)}:{count()}</p><button onClick={() => setCount(count() + 1)}>add</button></section>; }';

describe("application graph client transaction", () => {
  it("inherits native provider context, carries only unchanged source calls, and restores the graph before native rollback", async () => {
    const before = (await issued({ "app/main.tsx": SOURCE }, { seq: 0 })).prepared;
    const next = (
      await issued(
        { "app/main.tsx": SOURCE.replace('title="before"', 'title="after"') },
        { seq: 1 },
      )
    ).prepared;
    const rejected = (
      await issued(
        { "app/main.tsx": SOURCE.replace('title="before"', 'title="rejected"') },
        { seq: 2 },
      )
    ).prepared;
    const store = installClientExecution();
    const facet = store._$clientStore!;
    const cold = await install(before, facet, { ref: store._$ref });
    defineInterpretedSlots(cold.successor, store, noPorts);
    store._$define("app/other.tsx#Other" as SlotId, () => document.createElement("aside"));
    const Context = solid.createContext("missing");
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(
      () =>
        solid.createComponent(Context, {
          value: "native",
          get children() {
            return [
              store._$ref("app/main.tsx#App" as SlotId)({ context: Context }),
              store._$ref("app/other.tsx#Other" as SlotId)({}),
            ];
          },
        }),
      host,
    );
    let broken = false;
    const loader = createPatchLoader({
      initialImageId: imageA,
      libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== libraryHash,
      report: () => {},
      initialSlotHashes: new Map([
        ...slotKeysOf(cold.successor),
        ["app/other.tsx#Other" as SlotId, imageA],
      ]),
      moduleBroker: {
        importServed: async () => ({
          default(client: typeof store) {
            const shouldThrow = broken;
            client._$define("app/other.tsx#Other" as SlotId, () => {
              if (shouldThrow) throw new Error("native successor failed");
              return document.createElement("aside");
            });
          },
        }),
      },
    });
    try {
      expect(host.textContent).toBe("native:0add");
      host.querySelector("button")!.click();
      solid.flush();
      expect(host.textContent).toBe("native:1add");
      const successor = await install(next, facet, {
        ref: store._$ref,
        correspondence: accepted(before, next),
      });
      const update = await applyReservedPatch(
        loader,
        patchManifest(imageB, imageA, next.id, [{ slot: "app/other.tsx#Other", hash: imageB }]),
        successor.successor,
      );
      expect(update.failed).toEqual([]);
      expect(host.querySelector("p")!.title).toBe("before");
      update.commit();
      expect(loader.installedImageId).toBe(imageB);
      expect(host.querySelector("p")!.title).toBe("after");
      expect(host.textContent).toBe("native:1add");
      broken = true;
      const failing = await install(rejected, facet, {
        ref: store._$ref,
        correspondence: accepted(next, rejected),
      });
      const failed = await applyReservedPatch(
        loader,
        patchManifest(imageC, imageB, rejected.id, [{ slot: "app/other.tsx#Other", hash: imageC }]),
        failing.successor,
      );
      expect(() => failed.commit()).toThrow();
      expect(loader.installedImageId).toBe(imageB);
      expect(host.querySelector("p")!.title).toBe("after");
      expect(host.textContent).toBe("native:1add");
      host.querySelector("button")!.click();
      solid.flush();
      expect(host.textContent).toBe("native:2add");
    } finally {
      loader.dispose();
      dispose();
      store.dispose();
      host.remove();
    }
  });

  it("updates in place when a successor adds a module, keeping the unchanged page's counter; a later page edit keeps it too", async () => {
    const extra = { "app/extra.tsx": "export function Extra() { return <i>extra</i>; }" };
    const before = (await issued({ "app/main.tsx": SOURCE }, { seq: 0 })).prepared;
    const grown = (await issued({ "app/main.tsx": SOURCE, ...extra }, { seq: 1 })).prepared;
    const edited = (
      await issued(
        { "app/main.tsx": SOURCE.replace('title="before"', 'title="after"'), ...extra },
        { seq: 2 },
      )
    ).prepared;
    const store = installClientExecution();
    const facet = store._$clientStore!;
    const cold = await install(before, facet, { ref: store._$ref });
    defineInterpretedSlots(cold.successor, store, noPorts);
    const Context = solid.createContext("missing");
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(
      () =>
        solid.createComponent(Context, {
          value: "native",
          get children() {
            return store._$ref("app/main.tsx#App" as SlotId)({ context: Context }) as Element;
          },
        }),
      host,
    );
    const loader = createPatchLoader({
      initialImageId: imageA,
      libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== libraryHash,
      report: () => {},
      initialSlotHashes: slotKeysOf(cold.successor),
      moduleBroker: { importServed: async () => ({ default() {} }) },
    });
    try {
      host.querySelector("button")!.click();
      solid.flush();
      expect(host.textContent).toBe("native:1add");
      const added = await install(grown, facet, {
        ref: store._$ref,
        correspondence: accepted(before, grown),
      });
      expect(added.successor.replacesInstance).toBe(false);
      const update = await applyReservedPatch(
        loader,
        patchManifest(imageB, imageA, grown.id),
        added.successor,
      );
      expect(update.failed).toEqual([]);
      expect(update.landed.includes("app/main.tsx#App" as SlotId)).toBe(false);
      update.commit();
      solid.flush();
      expect(runningInterpretedRecord(facet)).toBe(grown.id);
      expect(host.textContent).toBe("native:1add");
      // The fill analogue: the page itself changes next, with accepted correspondence.
      const fill = await install(edited, facet, {
        ref: store._$ref,
        correspondence: accepted(grown, edited),
      });
      expect(fill.successor.replacesInstance).toBe(false);
      const filled = await applyReservedPatch(
        loader,
        patchManifest(imageC, imageB, edited.id),
        fill.successor,
      );
      expect(filled.failed).toEqual([]);
      filled.commit();
      solid.flush();
      expect(host.querySelector("p")!.title).toBe("after");
      expect(host.textContent).toBe("native:1add");
    } finally {
      loader.dispose();
      dispose();
      store.dispose();
      host.remove();
    }
  });

  it("runs controls imported from @solidjs/web as solid-js's, keeping For row state across a page edit", async () => {
    // `@solidjs/web` re-exports `solid-js`'s controls, so their roster heads are control-flow.
    const page = (title: string) =>
      'import { createSignal } from "solid-js"; import { For, Match, Switch } from "@solidjs/web"; ' +
      "function Row(props: { name: string }) { const [n, setN] = createSignal(0); " +
      "return <button onClick={() => setN(n() + 1)}>{props.name}:{n()}</button>; } " +
      `export function App() { return <main title="${title}"><For each={["a", "b"]}>{(name) => <Row name={name} />}</For>` +
      "<Switch><Match when={true}>m</Match></Switch></main>; }";
    const before = await issued({ "app/main.tsx": page("before") }, { seq: 0 });
    const edited = (await issued({ "app/main.tsx": page("after") }, { seq: 1 })).prepared;
    expect(
      before.roster.rows.flatMap((row) =>
        row.kind === "element" && row.head.kind === "control-flow" ? [row.head.binding] : [],
      ),
    ).toEqual(["For", "Switch", "Match"]);
    const store = installClientExecution();
    const facet = store._$clientStore!;
    const cold = await install(before.prepared, facet, { ref: store._$ref });
    defineInterpretedSlots(cold.successor, store, noPorts);
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(
      () => store._$ref("app/main.tsx#App" as SlotId)({}) as Element,
      host,
    );
    const loader = createPatchLoader({
      initialImageId: imageA,
      libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== libraryHash,
      report: () => {},
      initialSlotHashes: slotKeysOf(cold.successor),
      moduleBroker: { importServed: async () => ({ default() {} }) },
    });
    try {
      solid.flush();
      host.querySelector("button")!.click();
      solid.flush();
      expect(host.textContent).toBe("a:1b:0m");
      const fill = await install(edited, facet, {
        ref: store._$ref,
        correspondence: accepted(before.prepared, edited),
      });
      expect(fill.successor.replacesInstance).toBe(false);
      const update = await applyReservedPatch(
        loader,
        patchManifest(imageB, imageA, edited.id),
        fill.successor,
      );
      expect(update.failed).toEqual([]);
      update.commit();
      solid.flush();
      expect(host.querySelector("main")!.title).toBe("after");
      expect(host.textContent).toBe("a:1b:0m");
    } finally {
      loader.dispose();
      dispose();
      store.dispose();
      host.remove();
    }
  });

  it("updates an edited entry in place without re-landing either entry slot of its module, keeping both entries' state", async () => {
    const files = (label: string): Files => ({
      "app/main.tsx": "export default function App() { return <p>app</p>; }",
      "app/cards.tsx":
        'import { createSignal } from "solid-js"; ' +
        `export function A() { const [n, setN] = createSignal(0); return <button id="a" onClick={() => setN(n() + 1)}>a ${label}:{n()}</button>; } ` +
        'export function B() { const [n, setN] = createSignal(0); return <button id="b" onClick={() => setN(n() + 1)}>b:{n()}</button>; }',
    });
    const A = "app/cards.tsx#A" as SlotId,
      B = "app/cards.tsx#B" as SlotId;
    const before = (await issued(files("one"), { seq: 0 })).prepared;
    const next = (await issued(files("two"), { seq: 1 })).prepared;
    const store = installClientExecution();
    const facet = store._$clientStore!;
    const cold = await install(before, facet, { ref: store._$ref });
    defineInterpretedSlots(cold.successor, store, noPorts);
    // Rendered from outside the module, as an ESM parent places them.
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(() => [store._$ref(A)({}), store._$ref(B)({})], host);
    const loader = createPatchLoader({
      initialImageId: imageA,
      libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== libraryHash,
      report: () => {},
      initialSlotHashes: slotKeysOf(cold.successor),
      moduleBroker: { importServed: async () => ({ default() {} }) },
    });
    try {
      host.querySelector<HTMLButtonElement>("#a")!.click();
      host.querySelector<HTMLButtonElement>("#b")!.click();
      solid.flush();
      host.querySelector<HTMLButtonElement>("#b")!.click();
      solid.flush();
      expect(host.textContent).toBe("a one:1b:2");
      const b = host.querySelector("#b");
      const installed = await install(next, facet, {
        ref: store._$ref,
        correspondence: accepted(before, next),
      });
      expect(installed.successor.replacesInstance).toBe(false);
      const handle = await applyReservedPatch(
        loader,
        patchManifest(imageB, imageA, next.id),
        installed.successor,
      );
      expect(handle.failed).toEqual([]);
      expect(handle.landed).toEqual([moduleScopeSlot("app/cards.tsx")]);
      handle.commit();
      solid.flush();
      expect(host.textContent).toBe("a two:1b:2");
      expect(host.querySelector("#b")).toBe(b);
    } finally {
      loader.dispose();
      dispose();
      store.dispose();
      host.remove();
    }
  });

  it("updates a createRouter table's route component and rows in place, keeping a mounted route's state", async () => {
    // The table names its components as values; the Router mounts each by its slot, so a route
    // component renders as its own entry, not as an origin-less child of the entry that renders
    // the Router (which refused every later edit KST_INTERPRETED_CLIENT_UPDATE_REFUSED `state-origin-ambiguous`).
    const lead = `{ path: "/first", component: Info }, `;
    const files = (label: string, rows = "", first = lead): Files => ({
      "app/pages.tsx": `import { createSignal } from "solid-js";
export function Home() { const [n, setN] = createSignal(0); return <button id="home" onClick={() => setN(n() + 1)}>home {n()}</button>; }
export function Info() { return <p id="info">${label}</p>; }`,
      "app/router.tsx": `import { createRouter, defineRoute } from "@solidjs/router";
import { Home, Info } from "./pages";
export const Router = createRouter({ routes: [${first}defineRoute({ path: "/", component: Home }), { path: "/info", component: Info }${rows}] });`,
      "app/main.tsx": `import { Router } from "./router";
export default function App() { return <div><a id="to-info" href="/info">info</a><Router /></div>; }`,
    });
    const one = (await issued(files("one", "", ""), { seq: 0 })).prepared;
    const two = (await issued(files("two"), { seq: 1 })).prepared;
    const three = (await issued(files("three"), { seq: 2 })).prepared;
    const grown = (await issued(files("three", `, { path: "/more", component: Home }`), { seq: 3 }))
      .prepared;
    const library = Object.freeze({ ...native, ...nativeRouter });
    const importLibrary = async () => library;
    history.replaceState(null, "", "/");
    const store = installClientExecution();
    const facet = store._$clientStore!;
    const cold = await install(one, facet, { ref: store._$ref, library, importLibrary });
    defineInterpretedSlots(cold.successor, store, noPorts);
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(
      () => store._$ref("app/main.tsx#App" as SlotId)({}) as Element,
      host,
    );
    const loader = createPatchLoader({
      initialImageId: imageA,
      libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== libraryHash,
      report: () => {},
      initialSlotHashes: slotKeysOf(cold.successor),
      moduleBroker: { importServed: async () => ({ default() {} }) },
    });
    const settle = async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      solid.flush();
    };
    const apply = async (
      previous: PreparedNfRecord,
      next: PreparedNfRecord,
      imageId: ReleaseImageId,
      predecessorImageId: ReleaseImageId,
    ) => {
      const installed = await install(next, facet, {
        ref: store._$ref,
        library,
        importLibrary,
        correspondence: accepted(previous, next),
      });
      const update = await applyReservedPatch(
        loader,
        patchManifest(imageId, predecessorImageId, next.id),
        installed.successor,
      );
      expect(update.failed).toEqual([]);
      update.commit();
      solid.flush();
      expect(runningInterpretedRecord(facet)).toBe(next.id);
    };
    try {
      await settle();
      host.querySelector<HTMLButtonElement>("#home")!.click();
      solid.flush();
      expect(host.querySelector("#home")!.textContent).toBe("home 1");
      // A route component another route shows is edited and a row is inserted before the shown
      // route: the shown page keeps its state (a row's mount is keyed by its path, not position).
      await apply(one, two, imageB, imageA);
      expect(host.querySelector("#home")!.textContent).toBe("home 1");
      host.querySelector<HTMLAnchorElement>("#to-info")!.click();
      await settle();
      expect(host.querySelector("#info")!.textContent).toBe("two");
      // The shown route component is edited: it updates in place.
      await apply(two, three, imageC, imageB);
      expect(host.querySelector("#info")!.textContent).toBe("three");
      // The table gains a row: the new path serves its page.
      await apply(three, grown, asReleaseImageId(`b3:${"d".repeat(32)}`), imageC);
      expect(host.querySelector("#info")!.textContent).toBe("three");
      history.pushState(null, "", "/more");
      window.dispatchEvent(new PopStateEvent("popstate"));
      await settle();
      expect(host.querySelector("#home")!.textContent).toBe("home 0");
    } finally {
      loader.dispose();
      dispose();
      store.dispose();
      host.remove();
      history.replaceState(null, "", "/");
    }
  });

  it("keeps a createRouter table layout across its children's param changes and resets a layout on its own", async () => {
    // Router hands every level the merged params of the whole match; a level's mount identity
    // takes only the params its own path and its ancestors' paths name.
    const files: Files = {
      "app/pages.tsx": `export function Shell(props: { children?: unknown }) { globalThis.layoutRuns.push("shell"); return <div id="shell">{props.children}</div>; }
export function Team(props: { children?: unknown; params: { team: string } }) { globalThis.layoutRuns.push("team " + props.params.team); return <section>{props.children}</section>; }
export function Page(props: { params: { id?: string } }) { return <h1 id="page">page {props.params.id ?? "home"}</h1>; }`,
      "app/router.tsx": `import { createRouter } from "@solidjs/router";
import { Page, Shell, Team } from "./pages";
export const Router = createRouter({ routes: [{ path: "/", component: Shell, children: [
  { path: "/", component: Page }, { path: "/chat/:id", component: Page },
  { path: "/teams/:team", component: Team, children: [{ path: "/:id", component: Page }] },
] }] });`,
      "app/main.tsx": `import { Router } from "./router";
export default function App() { return <div><Router /></div>; }`,
    };
    const runs: string[] = [];
    Object.defineProperty(globalThis, "layoutRuns", { configurable: true, value: runs });
    const prepared = (await issued(files)).prepared;
    const library = Object.freeze({ ...native, ...nativeRouter });
    history.replaceState(null, "", "/");
    const store = installClientExecution();
    const cold = await install(prepared, store._$clientStore!, {
      ref: store._$ref,
      library,
      importLibrary: async () => library,
    });
    defineInterpretedSlots(cold.successor, store, noPorts);
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(
      () => store._$ref("app/main.tsx#App" as SlotId)({}) as Element,
      host,
    );
    const go = async (path: string) => {
      history.pushState(null, "", path);
      window.dispatchEvent(new PopStateEvent("popstate"));
      await new Promise((resolve) => setTimeout(resolve, 0));
      solid.flush();
      return host.querySelector("#page")?.textContent;
    };
    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      solid.flush();
      const shell = host.querySelector("#shell");
      expect(shell).not.toBeNull();
      expect(await go("/chat/a")).toBe("page a");
      expect(await go("/chat/b")).toBe("page b");
      expect(await go("/teams/x/1")).toBe("page 1");
      expect(await go("/teams/x/2")).toBe("page 2");
      expect(await go("/teams/y/2")).toBe("page 2");
      expect(await go("/")).toBe("page home");
      expect(runs).toEqual(["shell", "team x", "team y"]);
      expect(host.querySelector("#shell")).toBe(shell);
    } finally {
      dispose();
      store.dispose();
      host.remove();
      history.replaceState(null, "", "/");
      Reflect.deleteProperty(globalThis, "layoutRuns");
    }
  });

  it("a layout that gains a context provider in place serves it to its mounted route child", async () => {
    // Router places the page under the layout's run. Adopting its view across the layout's re-run
    // kept the owners it was created with, which lack the new provider: the update failed and
    // reverted with the context's ContextNotFoundError.
    const files = (next: boolean): Files => ({
      ...(next
        ? {
            "app/ui.tsx": `import { createContext, useContext } from "solid-js";
export const Pond = createContext<string>();
export function usePond() { return useContext(Pond); }`,
          }
        : {}),
      "app/pages.tsx": next
        ? `import { Pond, usePond } from "./ui";
export function Shell(props: { children?: unknown }) { return <Pond value="pond"><div id="shell">{props.children}</div></Pond>; }
export function Page() { return <h1 id="page">{usePond()}</h1>; }`
        : `export function Shell(props: { children?: unknown }) { return <div id="shell">{props.children}</div>; }
export function Page() { return <h1 id="page">stub</h1>; }`,
      "app/router.tsx": `import { createRouter } from "@solidjs/router";
import { Page, Shell } from "./pages";
export const Router = createRouter({ routes: [{ path: "/", component: Shell, children: [{ path: "/", component: Page }] }] });`,
      "app/main.tsx": `import { Router } from "./router";
export default function App() { return <div><Router /></div>; }`,
    });
    const before = (await issued(files(false), { seq: 0 })).prepared;
    const after = (await issued(files(true), { seq: 1 })).prepared;
    const library = Object.freeze({ ...native, ...nativeRouter });
    const importLibrary = async () => library;
    history.replaceState(null, "", "/");
    const store = installClientExecution();
    const facet = store._$clientStore!;
    const cold = await install(before, facet, { ref: store._$ref, library, importLibrary });
    defineInterpretedSlots(cold.successor, store, noPorts);
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(
      () => store._$ref("app/main.tsx#App" as SlotId)({}) as Element,
      host,
    );
    const loader = createPatchLoader({
      initialImageId: imageA,
      libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== libraryHash,
      report: () => {},
      initialSlotHashes: slotKeysOf(cold.successor),
      moduleBroker: { importServed: async () => ({ default() {} }) },
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      solid.flush();
      expect(host.querySelector("#page")!.textContent).toBe("stub");
      const installed = await install(after, facet, {
        ref: store._$ref,
        library,
        importLibrary,
        correspondence: accepted(before, after),
      });
      const update = await applyReservedPatch(
        loader,
        patchManifest(imageB, imageA, after.id),
        installed.successor,
      );
      expect(update.failed).toEqual([]);
      update.commit();
      solid.flush();
      expect(runningInterpretedRecord(facet)).toBe(after.id);
      expect(host.querySelector("#page")!.textContent).toBe("pond");
    } finally {
      loader.dispose();
      dispose();
      store.dispose();
      host.remove();
      history.replaceState(null, "", "/");
    }
  });

  /** Render `first`'s App over the interpreted Router; `apply` installs a later revision in place. */
  /** With `kit`, its exports are library components (not the client library's) that "ui-kit" names. */
  async function routedPage(first: Files, kit: Readonly<Record<string, unknown>> = {}) {
    const library = Object.freeze({ ...native, ...nativeRouter });
    const namespace = Object.freeze({ ...library, ...kit });
    const importLibrary = async () => namespace;
    let previous = (await issued(first, { seq: 0 })).prepared;
    history.replaceState(null, "", "/");
    const store = installClientExecution();
    const facet = store._$clientStore!;
    const cold = await install(previous, facet, { ref: store._$ref, library, importLibrary });
    defineInterpretedSlots(cold.successor, store, noPorts);
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(
      () => store._$ref("app/main.tsx#App" as SlotId)({}) as Element,
      host,
    );
    const loader = createPatchLoader({
      initialImageId: imageA,
      libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== libraryHash,
      report: () => {},
      initialSlotHashes: slotKeysOf(cold.successor),
      moduleBroker: { importServed: async () => ({ default() {} }) },
    });
    const images = [imageA, imageB, imageC, asReleaseImageId(`b3:${"d".repeat(32)}`)];
    let seq = 0;
    const settle = async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      solid.flush();
    };
    await settle();
    return {
      settle,
      text: (selector: string) => host.querySelector(selector)?.textContent,
      click: (selector: string) => {
        host.querySelector<HTMLElement>(selector)!.click();
        solid.flush();
      },
      resets: () => interpretedGraphOf(facet).handle.lastUpdate?.resets ?? [],
      /** With `preview`, the candidate paints as an agent preview first, as a streamed write does. */
      async apply(files: Files, preview = false) {
        seq++;
        const next = (await issued(files, { seq })).prepared;
        if (preview) {
          expect(
            previewInterpretedCandidate({ store: facet, ...previewOf(previous, next, `e${seq}`) }),
          ).toBe(true);
          await settle();
        }
        const installed = await install(next, facet, {
          ref: store._$ref,
          library,
          importLibrary,
          correspondence: accepted(previous, next),
        });
        const update = await applyReservedPatch(
          loader,
          patchManifest(images[seq]!, images[seq - 1]!, next.id),
          installed.successor,
        );
        expect(update.failed).toEqual([]);
        update.commit();
        solid.flush();
        expect(runningInterpretedRecord(facet)).toBe(next.id);
        previous = next;
      },
      close() {
        loader.dispose();
        dispose();
        store.dispose();
        host.remove();
        history.replaceState(null, "", "/");
      },
    };
  }

  /** A Router layout `Shell` returning `shell` around a counting `Page` that reads the `Pond` context. */
  const pond = (shell: string): Files => ({
    "app/pond.tsx": `import { createContext, useContext } from "solid-js";
export const Pond = createContext("none");
export function usePond() { return useContext(Pond); }`,
    "app/pages.tsx": `import { createSignal } from "solid-js";
import { Pond, usePond } from "./pond";
export function Shell(props: { children?: unknown }) { return ${shell}; }
export function Page() {
  globalThis.pageRuns.push(1);
  const [n, setN] = createSignal(0);
  return <button id="page" onClick={() => setN(n() + 1)}>{usePond()} {n()}</button>;
}`,
    "app/router.tsx": `import { createRouter } from "@solidjs/router";
import { Page, Shell } from "./pages";
export const Router = createRouter({ routes: [{ path: "/", component: Shell, children: [{ path: "/", component: Page }] }] });`,
    "app/main.tsx": `import { Router } from "./router";
export default function App() { return <div><Router /></div>; }`,
  });
  const PAGE_RESET = expect.objectContaining({
    code: "KST_CLIENT_STATE_RESET",
    binding: "n,setN",
    primitive: "createSignal",
  });

  it.each([
    {
      label: "loses its provider: the page reads the default, its state reset",
      before: `<Pond value="pond"><div>{props.children}</div></Pond>`,
      after: `<div>{props.children}</div>`,
      shows: "none 0",
      reset: true,
    },
    {
      label:
        "gains a provider of a context with a default: the page reads the provider, its state reset",
      before: `<div>{props.children}</div>`,
      after: `<Pond value="pond"><div>{props.children}</div></Pond>`,
      shows: "pond 0",
      reset: true,
    },
    {
      label: "changes its provider's value: the page re-runs with its state",
      before: `<Pond value="a"><div>{props.children}</div></Pond>`,
      after: `<Pond value="b"><div>{props.children}</div></Pond>`,
      shows: "b 1",
      reset: false,
    },
    {
      label: "swaps two nested providers of one context: the page re-runs with its state",
      before: `<Pond value="outer"><Pond value="inner"><div>{props.children}</div></Pond></Pond>`,
      after: `<Pond value="inner"><Pond value="outer"><div>{props.children}</div></Pond></Pond>`,
      shows: "outer 1",
      reset: false,
    },
  ])("a layout that $label", async ({ before, after, shows, reset }) => {
    const runs: number[] = [];
    Object.defineProperty(globalThis, "pageRuns", { configurable: true, value: runs });
    const page = await routedPage(pond(before));
    try {
      page.click("#page");
      expect(page.text("#page")).not.toMatch(/ 0$/);
      await page.apply(pond(after));
      expect(page.text("#page")).toBe(shows);
      expect(runs.length).toBe(2);
      if (reset) expect(page.resets()).toEqual(expect.arrayContaining([PAGE_RESET]));
      else expect(page.resets()).toEqual([]);
    } finally {
      page.close();
      Reflect.deleteProperty(globalThis, "pageRuns");
    }
  });

  it("a layout that re-runs under the same providers keeps its page and the page's state", async () => {
    const runs: number[] = [];
    Object.defineProperty(globalThis, "pageRuns", { configurable: true, value: runs });
    const page = await routedPage(pond(`<Pond value="pond"><div>{props.children}</div></Pond>`));
    try {
      page.click("#page");
      await page.apply(pond(`<Pond value="pond"><div id="edited">{props.children}</div></Pond>`));
      expect([page.text("#page"), runs.length, page.resets()]).toEqual(["pond 1", 1, []]);
    } finally {
      page.close();
      Reflect.deleteProperty(globalThis, "pageRuns");
    }
  });

  it.each([
    {
      label: "a reader inside a library component it renders reads the new value",
      page: `<Box><Reader /></Box>`,
      shows: "b",
    },
    {
      label: "a run that reads the context outside and inside its own provider reads both",
      page: `<span>{usePond()}<Pond value="inner">{usePond()}</Pond></span>`,
      shows: "binner",
    },
    {
      label: "a reader under the page's own provider of the old value keeps that value",
      page: `<Pond value="a"><Reader /></Pond>`,
      shows: "a",
    },
    {
      label:
        "a library component that reads the context is created again by its holder's re-run, reported as reset",
      page: `<Box reads={Pond} />`,
      shows: "box b",
      resets: [
        expect.objectContaining({
          code: "KST_CLIENT_STATE_RESET",
          declaration: "app/pages.tsx#Page",
          binding: "Box",
          primitive: "library-component",
        }),
      ],
    },
  ])(
    "a kept page under a layout whose value changes: $label",
    async ({ page: body, shows, resets = [] }) => {
      const files = (value: string): Files => ({
        "app/pond.tsx": `import { createContext, useContext } from "solid-js";
export const Pond = createContext("none");
export function usePond() { return useContext(Pond); }`,
        "app/pages.tsx": `import { Box } from "ui-kit";
import { Pond, usePond } from "./pond";
export function Shell(props: { children?: unknown }) { return <Pond value="${value}"><div>{props.children}</div></Pond>; }
function Reader() { return <>{usePond()}</>; }
export function Page() { return <p id="page">${body}</p>; }`,
        "app/router.tsx": `import { createRouter } from "@solidjs/router";
import { Page, Shell } from "./pages";
export const Router = createRouter({ routes: [{ path: "/", component: Shell, children: [{ path: "/", component: Page }] }] });`,
        "app/main.tsx": `import { Router } from "./router";
export default function App() { return <div><Router /></div>; }`,
      });
      // A library component: its children render under the detached root that keeps it. With `reads`,
      // it reads that context once, when created.
      const Box = (props: {
        readonly children?: unknown;
        readonly reads?: solid.Context<string>;
      }) => {
        const span = document.createElement("span");
        if (props.reads === undefined) web.insert(span, () => props.children);
        else span.textContent = `box ${solid.useContext(props.reads)}`;
        return span;
      };
      const page = await routedPage(files("a"), { Box });
      try {
        await page.apply(files("b"));
        expect([page.text("#page"), page.resets()]).toEqual([shows, resets]);
      } finally {
        page.close();
      }
    },
  );

  it.each([
    { label: "the page, its provider's value changed", child: false, after: "b", shows: "b:1" },
    {
      label: "a child of the page, its provider's value changed",
      child: true,
      after: "b",
      shows: "b:1",
    },
    { label: "the page, its provider removed", child: false, after: null, shows: "none:1" },
  ])(
    "a library instance a re-run holder re-claims reads its new context ($label), the holder's state kept",
    async ({ child, after, shows }) => {
      const box = `<Box context={Pond} n={n()} />`;
      const files = (value: string | null): Files => ({
        "app/pond.tsx": `import { createContext, useContext } from "solid-js";
export const Pond = createContext("none");
export function usePond() { return useContext(Pond); }`,
        "app/pages.tsx": `import { createSignal } from "solid-js";
import { Box } from "ui-kit";
import { Pond } from "./pond";
function Counter() {
  const [n, setN] = createSignal(0);
  return <button id="page" onClick={() => setN(n() + 1)}>${value === null ? box : `<Pond value="${value}">${box}</Pond>`}</button>;
}
export function Page() { return ${child ? "<div><Counter /></div>" : "<Counter />"}; }`,
        "app/router.tsx": `import { createRouter } from "@solidjs/router";
import { Page } from "./pages";
export const Router = createRouter({ routes: [{ path: "/", component: Page }] });`,
        "app/main.tsx": `import { Router } from "./router";
export default function App() { return <div><Router /></div>; }`,
      });
      // A library component that reads a context in its own computation.
      const Box = (props: { readonly context: solid.Context<string>; readonly n: number }) => {
        const span = document.createElement("span");
        web.insert(span, () => `${solid.useContext(props.context)}:${props.n}`);
        return span;
      };
      const page = await routedPage(files("a"), { Box });
      try {
        page.click("#page");
        expect(page.text("#page")).toBe("a:1");
        await page.apply(files(after));
        expect(page.text("#page")).toBe(shows);
      } finally {
        page.close();
      }
    },
  );

  it("a nested layout that reads a changed value and holds its pass re-runs once", async () => {
    // The reader's re-run waits on a pending read under a Loading that shows content, so its
    // previous run stays parked on screen. That parked run read the old value: taking it for a
    // reader again re-ran the layout, whose page placement retargeted again, without end.
    const files = (value: string): Files => ({
      "app/pond.tsx": `import { createContext, useContext } from "solid-js";
export const Pond = createContext("none");
export function usePond() { return useContext(Pond); }`,
      "app/pages.tsx": `import { createMemo } from "solid-js";
import { Pond, usePond } from "./pond";
export function Outer(props: { children?: unknown }) { return <Pond value="${value}">{props.children}</Pond>; }
export function Inner(props: { children?: unknown }) {
  globalThis.innerRuns.push(usePond());
  const held = createMemo(() => (globalThis.innerRuns.length > 1 ? globalThis.holdGate : "ready"));
  return <section><p id="held">{held()}</p>{props.children}</section>;
}
export function Page() { return <h1 id="page">{usePond()}</h1>; }`,
      "app/router.tsx": `import { createRouter } from "@solidjs/router";
import { Inner, Outer, Page } from "./pages";
export const Router = createRouter({ routes: [{ path: "/", component: Outer, children: [{ path: "/", component: Inner, children: [{ path: "/", component: Page }] }] }] });`,
      "app/main.tsx": `import { Loading } from "solid-js";
import { Router } from "./router";
export default function App() { return <div><Loading fallback={<p id="loading">loading</p>}><Router /></Loading></div>; }`,
    });
    const runs: string[] = [];
    let open!: (value: string) => void;
    const gate = new Promise<string>((resolve) => (open = resolve));
    Object.defineProperty(globalThis, "innerRuns", { configurable: true, value: runs });
    Object.defineProperty(globalThis, "holdGate", { configurable: true, value: gate });
    const page = await routedPage(files("a"));
    try {
      expect([page.text("#page"), page.text("#held")]).toEqual(["a", "ready"]);
      await page.apply(files("b"));
      open("released");
      await gate;
      await page.settle();
      expect([page.text("#page"), page.text("#held"), runs]).toEqual(["b", "released", ["a", "b"]]);
    } finally {
      page.close();
      Reflect.deleteProperty(globalThis, "innerRuns");
      Reflect.deleteProperty(globalThis, "holdGate");
    }
  });

  it.each([
    { preview: false, pending: false },
    { preview: true, pending: false },
    { preview: false, pending: true },
    { preview: true, pending: true },
  ])(
    "a kept layout that provides a value per run and whose child reads the Router updates in place (%o)",
    async ({ preview, pending }) => {
      // Pondr t1.s73: the layout reads the Router (an action) and provides a fresh object each run;
      // a child component and its Show branch read both. The re-run entry renders a new Router.
      const files = (extra: string): Files => ({
        "app/ui.tsx": `import { createContext, useContext } from "solid-js";
export const UI = createContext<{ open: () => boolean; setOpen: (v: boolean) => void }>();
export function useUI() { return useContext(UI)!; }`,
        "app/pages.tsx": `import { createMemo, createSignal, Show } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { UI, useUI } from "./ui";
function Dialog(props: { onGo: () => void }) { return <button id="go" onClick={() => props.onGo()}>go</button>; }
function Overlays() {
  const ui = useUI();
  const navigate = useNavigate();
  globalThis.overlayRuns.push(1);
  return <Show when={ui.open()}><Dialog onGo={() => { ui.setOpen(false); navigate("/info"); }} /></Show>;
}
export function Layout(props: { children?: unknown }) {
  const navigate = useNavigate();
  const [open, setOpen] = createSignal(false);
  const ui = { open, setOpen, navigate };
  return <UI value={ui}><main>{props.children}</main><Overlays /></UI>;
}
export function Home() {
  const ui = useUI();
  const data = createMemo(() => globalThis.homeGate);
  return <button id="page" onClick={() => ui.setOpen(true)}>{data()}</button>;
}
export function Info() { return <p id="page">Info</p>; }`,
        "app/router.tsx": `import { createRouter } from "@solidjs/router";
import { Home, Info, Layout } from "./pages";
export const Router = createRouter({ routes: [{ path: "/", component: Layout, children: [{ path: "/", component: Home }, { path: "/info", component: Info }] }] });`,
        "app/main.tsx": `import { Loading } from "solid-js";
import { Router } from "./router";
export default function App() { return <div><Loading fallback={<p id="loading">loading</p>}><Router /></Loading>${extra}</div>; }`,
      });
      const runs: number[] = [];
      let open!: (value: string) => void;
      const gate = new Promise<string>((resolve) => (open = resolve));
      Object.defineProperty(globalThis, "overlayRuns", { configurable: true, value: runs });
      Object.defineProperty(globalThis, "homeGate", {
        configurable: true,
        value: pending ? gate : "Home",
      });
      const page = await routedPage(files(""));
      try {
        await page.apply(files(`<p id="extra">extra</p>`), preview);
        open("Home");
        await gate;
        await page.settle();
        expect([page.text("#page"), page.text("#extra"), runs.length]).toEqual([
          "Home",
          "extra",
          preview ? 3 : 2,
        ]);
        page.click("#page");
        await page.settle();
        page.click("#go");
        await page.settle();
        expect([location.pathname, page.text("#page"), page.text("#go")]).toEqual([
          "/info",
          "Info",
          undefined,
        ]);
      } finally {
        page.close();
        Reflect.deleteProperty(globalThis, "overlayRuns");
        Reflect.deleteProperty(globalThis, "homeGate");
      }
    },
  );

  it.each([false, true])(
    "a kept page navigates through the Router its re-run entry renders (preview first: %s)",
    async (preview) => {
      // The entry rendering the Router re-ran in place and rendered a new Router; the kept page's
      // `useNavigate` named the old one, which wrote the address and rendered nothing (Pondr t1.s78).
      const files = (extra: string): Files => ({
        "app/pages.tsx": `import { useNavigate } from "@solidjs/router";
export function Home() { const navigate = useNavigate(); return <button id="page" onClick={() => navigate("/info")}>Home</button>; }
export function Info() { const navigate = useNavigate(); return <button id="page" onClick={() => navigate("/nowhere")}>Info</button>; }`,
        "app/router.tsx": `import { createRouter } from "@solidjs/router";
import { Home, Info } from "./pages";
export const Router = createRouter({ routes: [{ path: "/", component: Home }, { path: "/info", component: Info }] });`,
        "app/main.tsx": `import { Router } from "./router";
export default function App() { return <div><Router />${extra}</div>; }`,
      });
      const page = await routedPage(files(""));
      try {
        await page.apply(files(`<p id="extra">extra</p>`), preview);
        expect([page.text("#page"), page.text("#extra")]).toEqual(["Home", "extra"]);
        page.click("#page");
        await page.settle();
        expect([location.pathname, page.text("#page")]).toEqual(["/info", "Info"]);
        // An unmatched address shows the Router's not-found page, not the previous route's view.
        page.click("#page");
        await page.settle();
        expect([location.pathname, page.text("#page"), page.text("h1")]).toEqual([
          "/nowhere",
          undefined,
          "Page not found",
        ]);
      } finally {
        page.close();
      }
    },
  );

  // BUGS #6612: the interpreted Router's navigation probe, as the generated native Router's.
  it("an interpreted createRouter's navigation probe is pending exactly while it holds the previous page, and leaves with the Router", async () => {
    const files: Files = {
      "app/pages.tsx": `import { createMemo } from "solid-js";
export function Home() { return <h1 id="page">Home</h1>; }
export function Slow() { const text = createMemo(() => globalThis.slowGate); return <h1 id="page">{text()}</h1>; }`,
      "app/router.tsx": `import { createRouter } from "@solidjs/router";
import { Home, Slow } from "./pages";
export const Router = createRouter({ routes: [{ path: "/", component: Home }, { path: "/slow", component: Slow }] });`,
      "app/main.tsx": `import { Router } from "./router";
export default function App() { return <div><a id="to-slow" href="/slow">slow</a><Router /></div>; }`,
    };
    let open!: (value: string) => void;
    const gate = new Promise<string>((resolve) => (open = resolve));
    Object.defineProperty(globalThis, "slowGate", { configurable: true, value: gate });
    const prepared = (await issued(files)).prepared;
    const library = Object.freeze({ ...native, ...nativeRouter });
    history.replaceState(null, "", "/");
    const store = installClientExecution();
    const cold = await install(prepared, store._$clientStore!, {
      ref: store._$ref,
      library,
      importLibrary: async () => library,
    });
    defineInterpretedSlots(cold.successor, store, noPorts);
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(
      () => store._$ref("app/main.tsx#App" as SlotId)({}) as Element,
      host,
    );
    const settle = async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      solid.flush();
    };
    const page = () => host.querySelector("#page")?.textContent;
    try {
      await settle();
      expect([page(), routerNavigationPendingV1(globalThis)]).toEqual(["Home", false]);
      host.querySelector<HTMLAnchorElement>("#to-slow")!.click();
      await settle();
      expect([page(), routerNavigationPendingV1(globalThis)]).toEqual(["Home", true]);
      open("Slow");
      await gate;
      await settle();
      expect([page(), routerNavigationPendingV1(globalThis)]).toEqual(["Slow", false]);
    } finally {
      dispose();
      store.dispose();
      host.remove();
      history.replaceState(null, "", "/");
      Reflect.deleteProperty(globalThis, "slowGate");
    }
    const probes = (globalThis as Record<symbol, Set<unknown> | undefined>)[
      Symbol.for(ROUTER_NAVIGATION_PROBES_KEY)
    ];
    expect(probes?.size ?? 0).toBe(0);
  });

  it("an interpreted createRouter takes Helm's navigate request for its lifetime", async () => {
    const files: Files = {
      "app/pages.tsx": `export function Home() { return <h1 id="page">Home</h1>; }
export function Info() { return <h1 id="page">Info</h1>; }`,
      "app/router.tsx": `import { createRouter } from "@solidjs/router";
import { Home, Info } from "./pages";
export const Router = createRouter({ routes: [{ path: "/", component: Home }, { path: "/info", component: Info }] });`,
      "app/main.tsx": `import { Router } from "./router";
export default function App() { return <div><Router /></div>; }`,
    };
    const prepared = (await issued(files)).prepared;
    const library = Object.freeze({ ...native, ...nativeRouter });
    history.replaceState(null, "", "/");
    const store = installClientExecution();
    const cold = await install(prepared, store._$clientStore!, {
      ref: store._$ref,
      library,
      importLibrary: async () => library,
    });
    defineInterpretedSlots(cold.successor, store, noPorts);
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(
      () => store._$ref("app/main.tsx#App" as SlotId)({}) as Element,
      host,
    );
    const settle = async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      solid.flush();
    };
    const request = (path: string) => {
      const event = new CustomEvent(APPLICATION_NAVIGATE_EVENT, {
        cancelable: true,
        detail: { path },
      });
      document.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const page = () => host.querySelector("#page")?.textContent;
    try {
      await settle();
      expect(page()).toBe("Home");
      // Another origin and a relative path are not the Router's: nobody cancels them.
      expect([request("//elsewhere.test/info"), request("info")]).toEqual([false, false]);
      expect(request("/info")).toBe(true);
      await settle();
      expect([page(), location.pathname]).toEqual(["Info", "/info"]);
    } finally {
      dispose();
      store.dispose();
      host.remove();
      history.replaceState(null, "", "/");
    }
    // The listener leaves with the Router.
    expect(request("/")).toBe(false);
  });

  describe("a preview that adds a createRouter table row over a later module's load-time host call", () => {
    /**
     * Modules load in path order, each after what it imports, so `app/zlater.tsx` loads after the
     * table and the preview re-runs only `Router`. A load-time statement there that calls host code
     * outside the update guard's list (`action`, an `Intl` constructor) is not read by the table.
     */
    const files = (later: string, rows = ""): Files => ({
      "app/pages.tsx": `export function Home() { return <p id="home">home</p>; }
export function More() { return <p id="more">more</p>; }`,
      "app/router.tsx": `import { createRouter } from "@solidjs/router";
import { Home, More } from "./pages";
export const Router = createRouter({ routes: [{ path: "/", component: Home }${rows}] });`,
      "app/zlater.tsx": later,
      "app/main.tsx": `import { Router } from "./router";
import { held } from "./zlater";
export default function App() { return <div data-held={typeof held}><Router /></div>; }`,
    });
    const MORE = `, { path: "/more", component: More }`;
    const settle = async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      solid.flush();
    };
    it.each([
      { label: "nothing", later: "export const held = 1;" },
      {
        label: "a client query",
        later: `import { query } from "@solidjs/router";\nexport const held = query(async (k: string) => k, "q");`,
      },
      {
        label: "a Router action",
        later: `import { action } from "@solidjs/router";\nexport const held = action(async (n: number) => n, "save");`,
      },
      {
        label: "an Intl constructor",
        later: `export const held = new Intl.NumberFormat("en");`,
      },
    ])("paints over $label", async ({ later }) => {
      const saved = (await issued(files(later), { seq: 0 })).prepared;
      const grown = (await issued(files(later, MORE), { seq: 1 })).prepared;
      const library = Object.freeze({ ...native, ...nativeRouter });
      history.replaceState(null, "", "/");
      const store = installClientExecution();
      const facet = store._$clientStore!;
      const cold = await install(saved, facet, {
        ref: store._$ref,
        library,
        importLibrary: async () => library,
      });
      defineInterpretedSlots(cold.successor, store, noPorts);
      const host = document.createElement("div");
      document.body.append(host);
      const dispose = web.render(
        () => store._$ref("app/main.tsx#App" as SlotId)({}) as Element,
        host,
      );
      try {
        await settle();
        expect(host.querySelector("#home")).not.toBeNull();
        expect(
          previewInterpretedCandidate({ store: facet, ...previewOf(saved, grown, "e1") }),
        ).toBe(true);
        history.pushState(null, "", "/more");
        window.dispatchEvent(new PopStateEvent("popstate"));
        await settle();
        expect(host.querySelector("#more")).not.toBeNull();
      } finally {
        revertClientPreview(facet);
        dispose();
        store.dispose();
        host.remove();
        history.replaceState(null, "", "/");
      }
    });
  });

  describe("a candidate renaming the shown route's component", () => {
    // As a streamed write renaming the open page's component: each candidate drops the shown
    // entry and adds the renamed one, which the table names for the shown path.
    const files = (name: string, label: string): Files => ({
      "app/menu.tsx": `export default function ${name}() { return <h1 id="menu-title">${label}</h1>; }`,
      "app/router.tsx": `import { createRouter } from "@solidjs/router";
import ${name} from "./menu";
export const Router = createRouter({ routes: [{ path: "/menu", component: ${name} }] });`,
      "app/main.tsx": `import { createSignal } from "solid-js";
import { Router } from "./router";
export default function App() { const [n, setN] = createSignal(0); return <div><button id="count" onClick={() => setN(n() + 1)}>count {n()}</button><Router /></div>; }`,
    });
    const library = Object.freeze({ ...native, ...nativeRouter });
    const importLibrary = async () => library;
    const settle = async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      solid.flush();
    };
    /** `saved` installed and rendered at `/menu`, its `App` counter clicked once. */
    async function mounted(saved: PreparedNfRecord) {
      history.replaceState(null, "", "/menu");
      const store = installClientExecution();
      const facet = store._$clientStore!;
      const cold = await install(saved, facet, { ref: store._$ref, library, importLibrary });
      defineInterpretedSlots(cold.successor, store, noPorts);
      const host = document.createElement("div");
      document.body.append(host);
      const dispose = web.render(
        () => store._$ref("app/main.tsx#App" as SlotId)({}) as Element,
        host,
      );
      const loader = createPatchLoader({
        initialImageId: imageA,
        libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== libraryHash,
        report: () => {},
        initialSlotHashes: slotKeysOf(cold.successor),
        moduleBroker: { importServed: async () => ({ default() {} }) },
      });
      await settle();
      host.querySelector<HTMLButtonElement>("#count")!.click();
      solid.flush();
      return {
        facet,
        title: () => host.querySelector("#menu-title")?.textContent,
        count: () => host.querySelector("#count")?.textContent,
        async preview(next: PreparedNfRecord) {
          const painted = previewInterpretedCandidate({
            store: facet,
            ...previewOf(saved, next, "e1"),
          });
          await settle();
          return painted;
        },
        /** The release of `next`: whether it replaced the instance, and what failed. */
        async release(next: PreparedNfRecord) {
          const installed = await install(next, facet, {
            ref: store._$ref,
            library,
            importLibrary,
            correspondence: accepted(saved, next),
          });
          const update = await applyReservedPatch(
            loader,
            patchManifest(imageB, imageA, next.id),
            installed.successor,
          );
          if (update.failed.length === 0) update.commit();
          await settle();
          return {
            replacesInstance: installed.successor.replacesInstance,
            failed: update.failed,
            running: runningInterpretedRecord(facet),
          };
        },
        close() {
          revertClientPreview(facet);
          loader.dispose();
          dispose();
          store.dispose();
          host.remove();
          history.replaceState(null, "", "/");
        },
      };
    }

    it("paints its preview on that route, a revert shows the saved page, and the release after it updates in place", async () => {
      const saved = (await issued(files("MenuPage", "Saved menu"), { seq: 0 })).prepared;
      const one = (await issued(files("Menu", "Menu one"), { seq: 0 })).prepared;
      const two = (await issued(files("Menu", "Menu two"), { seq: 1 })).prepared;
      const app = await mounted(saved);
      try {
        expect(app.title()).toBe("Saved menu");
        // The Router's page of the dropped entry gives way to the candidate's, whose slot the
        // preview defined first (refused before: KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE `entry-removed`).
        expect(await app.preview(one)).toBe(true);
        expect(app.title()).toBe("Menu one");
        revertClientPreview(app.facet, "e1");
        await settle();
        expect(app.title()).toBe("Saved menu");
        expect(await app.preview(one)).toBe(true);
        expect(await app.preview(two)).toBe(true);
        expect(app.title()).toBe("Menu two");
        expect(await app.release(two)).toEqual({
          replacesInstance: false,
          failed: [],
          running: two.id,
        });
        expect([app.title(), app.count()]).toEqual(["Menu two", "count 1"]);
      } finally {
        app.close();
      }
    });

    it("whose new page renders pending has no preview: the Router keeps the saved page", async () => {
      // No `Loading` above the Router: its branch holds the saved page until the async settles.
      const saved = (await issued(files("MenuPage", "Saved menu"), { seq: 0 })).prepared;
      const pending = (
        await issued(
          {
            ...files("Menu", "unused"),
            "app/menu.tsx": `import { createMemo } from "solid-js";
export default function Menu() { const label = createMemo(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); return "Menu async"; }); return <h1 id="menu-title">{label()}</h1>; }`,
          },
          { seq: 0 },
        )
      ).prepared;
      const app = await mounted(saved);
      try {
        expect(await app.preview(pending)).toBe(false);
        await new Promise((resolve) => setTimeout(resolve, 60));
        solid.flush();
        expect([app.title(), app.count()]).toEqual(["Saved menu", "count 1"]);
      } finally {
        app.close();
      }
    });

    it("released with no preview, mounts it fresh", async () => {
      const saved = (await issued(files("MenuPage", "Saved menu"), { seq: 0 })).prepared;
      const two = (await issued(files("Menu", "Menu two"), { seq: 1 })).prepared;
      const app = await mounted(saved);
      try {
        expect(await app.release(two)).toEqual({
          replacesInstance: true,
          failed: [],
          running: two.id,
        });
        expect([app.title(), app.count()]).toEqual(["Menu two", "count 0"]);
      } finally {
        app.close();
      }
    });
  });

  describe("module-scope Router actions across a preview and a release", () => {
    /** The real Router's action registry (`@solidjs/router` patch): URL to action function. */
    const registry = (nativeRouter as unknown as { _$actionRegistry: Map<string, unknown> })
      ._$actionRegistry;
    const url = (name: string) => `https://action/${name}`;
    /** This case's registry rows, by the action names it uses. */
    const rows = (...names: string[]) =>
      new Map(
        names.flatMap((name) =>
          registry.has(url(name)) ? [[url(name), registry.get(url(name))]] : [],
        ),
      );
    const library = Object.freeze({ ...native, ...nativeRouter });
    const importLibrary = async () => library;
    const settle = async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      solid.flush();
    };
    /**
     * A createRouter table app. `app/zlater.tsx` loads after the table (modules load in path
     * order, each after what it imports); `pages` adds to `app/pages.tsx`.
     */
    const project = (input: {
      readonly later: string;
      readonly held: string;
      readonly rows?: string;
      readonly pages?: string;
      readonly imports?: string;
      readonly extra?: Files;
    }): Files => ({
      "app/pages.tsx": `${input.pages ?? ""}
export function Home() { return <p id="home">home</p>; }
export function More() { return <p id="more">more</p>; }`,
      "app/router.tsx": `import { createRouter } from "@solidjs/router";
import { Home, More${input.imports ?? ""} } from "./pages";
export const Router = createRouter({ routes: [{ path: "/", component: Home }${input.rows ?? ""}] });`,
      "app/zlater.tsx": input.later,
      "app/main.tsx": `import { Router } from "./router";
import { ${input.held} } from "./zlater";
export default function App() { return <div data-held={typeof ${input.held.split(",")[0]}}><Router /></div>; }`,
      ...input.extra,
    });
    /** `saved` installed and rendered, with a patch loader whose exact reload is a spy. */
    async function mounted(saved: PreparedNfRecord) {
      history.replaceState(null, "", "/");
      const store = installClientExecution();
      const facet = store._$clientStore!;
      const cold = await install(saved, facet, { ref: store._$ref, library, importLibrary });
      defineInterpretedSlots(cold.successor, store, noPorts);
      const host = document.createElement("div");
      document.body.append(host);
      const dispose = web.render(
        () => store._$ref("app/main.tsx#App" as SlotId)({}) as Element,
        host,
      );
      const exactReload = {
        reloadScopeId: "reload:actions",
        resolveExactReload: vi.fn(async () => ({ ok: true as const })),
        prepareExactReload: vi.fn(async () => {
          throw new Error("unexpected exact reload");
        }),
        replaceDocument: vi.fn(),
      };
      const loader = createPatchLoader({
        initialImageId: imageA,
        libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== libraryHash,
        report: () => {},
        initialSlotHashes: slotKeysOf(cold.successor),
        moduleBroker: { importServed: async () => ({ default() {} }) },
        exactReload: exactReload as unknown as NonNullable<
          Parameters<typeof createPatchLoader>[0]["exactReload"]
        >,
      });
      await settle();
      return {
        host,
        facet,
        exactReload,
        read: (path: string, name: string) => interpretedGraphOf(facet).handle.read(path, name),
        /**
         * The agent preview of `next` over `base`: `paints`, or KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE when it has no
         * preview. That refusal is answered, never thrown: the save mounts the candidate fresh.
         */
        preview(
          next: PreparedNfRecord,
          base = saved,
        ): "paints" | "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE" {
          return previewInterpretedCandidate({ store: facet, ...previewOf(base, next, "e1") })
            ? "paints"
            : "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE";
        },
        revert: () => revertClientPreview(facet, "e1"),
        /** The release of `next` over `base` (image `from` to `to`), committed when it applied cleanly. */
        async release(next: PreparedNfRecord, base = saved, [to, from] = [imageB, imageA]) {
          const installed = await install(next, facet, {
            ref: store._$ref,
            library,
            importLibrary,
            correspondence: accepted(base, next),
          });
          const update = await applyReservedPatch(
            loader,
            patchManifest(to, from, next.id),
            installed.successor,
          );
          if (update.failed.length === 0) update.commit();
          await settle();
          return { failed: update.failed, running: runningInterpretedRecord(facet) };
        },
        close() {
          revertClientPreview(facet);
          loader.dispose();
          dispose();
          store.dispose();
          host.remove();
          history.replaceState(null, "", "/");
        },
      };
    }

    it("(a) a table row added over a later module's action and query: paints, reverts exactly and releases in place", async () => {
      const later = `import { action, query } from "@solidjs/router";
export const load = query(async (k: string) => k, "load-a");
export const save = action(async (n: number) => n + 1, "save-a");`;
      const saved = (await issued(project({ later, held: "save, load" }), { seq: 0 })).prepared;
      const grown = (
        await issued(
          project({ later, held: "save, load", rows: `, { path: "/more", component: More }` }),
          {
            seq: 1,
          },
        )
      ).prepared;
      const app = await mounted(saved);
      try {
        const Router = app.read("app/router.tsx", "Router");
        const save = app.read("app/zlater.tsx", "save");
        const before = rows("save-a");
        expect(before.get(url("save-a"))).toBe(save);
        expect(app.preview(grown)).toBe("paints");
        history.pushState(null, "", "/more");
        window.dispatchEvent(new PopStateEvent("popstate"));
        await settle();
        expect(app.host.querySelector("#more")).not.toBeNull();
        app.revert();
        expect(app.read("app/router.tsx", "Router")).toBe(Router);
        expect(app.read("app/zlater.tsx", "save")).toBe(save);
        expect(rows("save-a")).toEqual(before);
        expect(await app.release(grown)).toEqual({ failed: [], running: grown.id });
        expect(app.exactReload.resolveExactReload).not.toHaveBeenCalled();
        expect(app.read("app/zlater.tsx", "save")).toBe(save);
        expect(rows("save-a")).toEqual(before);
      } finally {
        app.close();
      }
    });

    it("(b) an edited action body: paints, a revert restores the registry, and the release's registry is a fresh mount's", async () => {
      const later = (k: number) => `import { action } from "@solidjs/router";
export const save = action(async (n: number) => n + ${k}, "save-b");`;
      const saved = (await issued(project({ later: later(1), held: "save" }), { seq: 0 })).prepared;
      const edited = (await issued(project({ later: later(2), held: "save" }), { seq: 1 }))
        .prepared;
      const app = await mounted(saved);
      try {
        const save = app.read("app/zlater.tsx", "save");
        const before = rows("save-b");
        expect(app.preview(edited)).toBe("paints");
        const previewed = app.read("app/zlater.tsx", "save");
        expect(previewed).not.toBe(save);
        expect(rows("save-b")).toEqual(new Map([[url("save-b"), previewed]]));
        app.revert();
        expect(app.read("app/zlater.tsx", "save")).toBe(save);
        expect(rows("save-b")).toEqual(before);
        expect([...registry.keys()].filter((key) => key === url("save-b"))).toHaveLength(1);
        expect(await app.release(edited)).toEqual({ failed: [], running: edited.id });
        expect(app.exactReload.resolveExactReload).not.toHaveBeenCalled();
        const released = app.read("app/zlater.tsx", "save");
        expect(released).not.toBe(save);
        expect(rows("save-b")).toEqual(new Map([[url("save-b"), released]]));
      } finally {
        app.close();
      }
    });

    it("(c) an added page module that declares an action: paints, reverts exactly and releases in place", async () => {
      const later = `export const held = 1;`;
      const page = `import { action } from "@solidjs/router";
export const add = action(async () => 1, "add-c");
export function Add() { return <p id="add">add</p>; }`;
      const saved = (await issued(project({ later, held: "held" }), { seq: 0 })).prepared;
      const grown = (
        await issued(
          project({
            later,
            held: "held",
            imports: ", Add",
            pages: `export { Add } from "./add";`,
            rows: `, { path: "/add", component: Add }`,
            extra: { "app/add.tsx": page },
          }),
          { seq: 1 },
        )
      ).prepared;
      const app = await mounted(saved);
      try {
        expect(rows("add-c")).toEqual(new Map());
        expect(app.preview(grown)).toBe("paints");
        expect(rows("add-c")).toEqual(new Map([[url("add-c"), app.read("app/add.tsx", "add")]]));
        app.revert();
        expect(rows("add-c")).toEqual(new Map());
        expect(await app.release(grown)).toEqual({ failed: [], running: grown.id });
        expect(app.exactReload.resolveExactReload).not.toHaveBeenCalled();
        expect(rows("add-c")).toEqual(new Map([[url("add-c"), app.read("app/add.tsx", "add")]]));
      } finally {
        app.close();
      }
    });

    it("(d) a renamed and a removed action leave no stale registry key after the release", async () => {
      const saved = (
        await issued(
          project({
            later: `import { action } from "@solidjs/router";
export const save = action(async (n: number) => n, "old-d");
export const gone = action(async (n: number) => n, "gone-d");`,
            held: "save",
          }),
          { seq: 0 },
        )
      ).prepared;
      const renamed = (
        await issued(
          project({
            later: `import { action } from "@solidjs/router";
export const save = action(async (n: number) => n, "new-d");`,
            held: "save",
          }),
          { seq: 1 },
        )
      ).prepared;
      const app = await mounted(saved);
      try {
        expect(await app.release(renamed)).toEqual({ failed: [], running: renamed.id });
        expect(app.exactReload.resolveExactReload).not.toHaveBeenCalled();
        expect(rows("old-d", "gone-d", "new-d")).toEqual(
          new Map([[url("new-d"), app.read("app/zlater.tsx", "save")]]),
        );
      } finally {
        app.close();
      }
    });

    it("(e) two modules registering one action name, one of them edited, falls back", async () => {
      // Load order decides which one a fresh start keeps; an in-place update cannot replay it.
      const later = (k: number) => `import { action } from "@solidjs/router";
export const save = action(async (n: number) => n + ${k}, "dup-e");`;
      const other = {
        "app/yother.tsx": `import { action } from "@solidjs/router";
export const other = action(async (n: number) => n, "dup-e");`,
      };
      const saved = (
        await issued(project({ later: later(1), held: "save", extra: other }), { seq: 0 })
      ).prepared;
      const edited = (
        await issued(project({ later: later(2), held: "save", extra: other }), { seq: 1 })
      ).prepared;
      const app = await mounted(saved);
      try {
        const before = rows("dup-e");
        // The update guard stops the preview's re-run: no preview, and no error to report.
        expect(app.preview(edited)).toBe("KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE");
        expect(rows("dup-e")).toEqual(before);
        // The release's reveal stops the same way (its document then reloads exactly). The
        // registry journal's verdict, not an earlier refusal of the re-run's `action` call.
        await expect(app.release(edited)).rejects.toMatchObject({
          code: "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE",
          params: {
            reason: "module-state-written",
            detail: `action ${url("dup-e")} is also registered by code the update keeps; a fresh start's module order decides which one holds it`,
          },
        });
        expect(rows("dup-e")).toEqual(before);
      } finally {
        app.close();
      }
    });

    /** A library's action, registered as a library registers when it loads. */
    const libraryAction = (name: string) =>
      (
        nativeRouter as unknown as { action: (fn: () => Promise<number>, name: string) => unknown }
      ).action(async () => 0, name);

    it("(f) a removed action that took over a library's url at load updates in place and gives the url back", async () => {
      const lib = libraryAction("lib-f");
      const later = (extra: string) => `import { action } from "@solidjs/router";
export const keep = action(async (n: number) => n, "keep-f");
${extra}`;
      const saved = (
        await issued(
          project({
            later: later(`export const save = action(async (n: number) => n, "lib-f");`),
            held: "keep",
          }),
          { seq: 0 },
        )
      ).prepared;
      const removed = (await issued(project({ later: later(""), held: "keep" }), { seq: 1 }))
        .prepared;
      const app = await mounted(saved);
      try {
        const save = app.read("app/zlater.tsx", "save");
        expect(rows("lib-f")).toEqual(new Map([[url("lib-f"), save]]));
        expect(app.preview(removed)).toBe("paints");
        app.revert();
        expect(rows("lib-f")).toEqual(new Map([[url("lib-f"), save]]));
        expect(await app.release(removed)).toEqual({ failed: [], running: removed.id });
        expect(app.exactReload.resolveExactReload).not.toHaveBeenCalled();
        // A fresh start of the removed code holds the library's action.
        expect(rows("lib-f")).toEqual(new Map([[url("lib-f"), lib]]));
      } finally {
        app.close();
        registry.delete(url("lib-f"));
      }
    });

    it("(g) a revert keeps a re-run's url that kept code registered while the preview showed", async () => {
      const later = (k: number) => `import { action } from "@solidjs/router";
export const save = action(async (n: number) => n + ${k}, "late-g");`;
      const saved = (await issued(project({ later: later(1), held: "save" }), { seq: 0 })).prepared;
      const edited = (await issued(project({ later: later(2), held: "save" }), { seq: 1 }))
        .prepared;
      const app = await mounted(saved);
      try {
        const save = app.read("app/zlater.tsx", "save");
        expect(rows("late-g")).toEqual(new Map([[url("late-g"), save]]));
        expect(app.preview(edited)).toBe("paints");
        expect(rows("late-g")).toEqual(
          new Map([[url("late-g"), app.read("app/zlater.tsx", "save")]]),
        );
        // Kept host code (a library component rendering) registers the url while the preview shows.
        const rendered = (
          nativeRouter as unknown as {
            action: (fn: () => Promise<number>, name: string) => unknown;
          }
        ).action(async () => 0, "late-g");
        app.revert();
        // It registered after load, so under the saved code it holds the url too.
        expect(rows("late-g")).toEqual(new Map([[url("late-g"), rendered]]));
      } finally {
        app.close();
        registry.delete(url("late-g"));
      }
    });

    it("(h) a fresh instance drops its predecessor's registrations, so a later removal previews in place", async () => {
      // A changed non-declaration statement (`n = 2;`) needs a fresh instance.
      const later = (n: number, actions: string[]) => `import { action } from "@solidjs/router";
let n = 0;
n = ${n};
${actions.map((name) => `export const ${name} = action(async () => n, "${name}-h");`).join("\n")}`;
      const record = async (n: number, actions: string[], seq: number) =>
        (await issued(project({ later: later(n, actions), held: "keep" }), { seq })).prepared;
      const saved = await record(1, ["keep", "drop", "gone"], 0);
      const fresh = await record(2, ["keep", "drop"], 1);
      const removed = await record(2, ["keep"], 2);
      const app = await mounted(saved);
      try {
        expect(rows("keep-h", "drop-h", "gone-h").size).toBe(3);
        expect(await app.release(fresh)).toEqual({ failed: [], running: fresh.id });
        // Only the fresh instance's actions stay registered.
        expect(rows("keep-h", "drop-h", "gone-h")).toEqual(
          new Map([
            [url("keep-h"), app.read("app/zlater.tsx", "keep")],
            [url("drop-h"), app.read("app/zlater.tsx", "drop")],
          ]),
        );
        // Its actions took over no registration, so removing one updates in place.
        expect(app.preview(removed, fresh)).toBe("paints");
      } finally {
        app.close();
        for (const name of ["keep-h", "drop-h", "gone-h"]) registry.delete(url(name));
      }
    });

    it("(i) an aborted fresh instance leaves its predecessor's registrations", async () => {
      const later = (n: number, actions: string[]) => `import { action } from "@solidjs/router";
let n = 0;
n = ${n};
${actions.map((name) => `export const ${name} = action(async () => n, "${name}-i");`).join("\n")}`;
      const saved = (
        await issued(project({ later: later(1, ["keep", "drop"]), held: "keep" }), { seq: 0 })
      ).prepared;
      // A fresh instance whose page throws when it renders: the release aborts.
      const broken = (
        await issued(
          project({
            later: later(2, ["keep"]),
            held: "keep",
            extra: {
              "app/pages.tsx": `export function Home(): any { const bad: any = undefined; return bad(); }
export function More() { return <p id="more">more</p>; }`,
            },
          }),
          { seq: 1 },
        )
      ).prepared;
      const app = await mounted(saved);
      try {
        const before = rows("keep-i", "drop-i");
        expect(before.size).toBe(2);
        await expect(app.release(broken)).rejects.toThrow();
        expect(app.read("app/zlater.tsx", "keep")).toBe(before.get(url("keep-i")));
        expect(rows("keep-i", "drop-i")).toEqual(before);
      } finally {
        app.close();
        for (const name of ["keep-i", "drop-i"]) registry.delete(url(name));
      }
    });

    it("(j) a fresh instance keeps a library's url its predecessor took over", async () => {
      const lib = libraryAction("lib-j");
      const later = (n: number, actions: string[]) => `import { action } from "@solidjs/router";
let n = 0;
n = ${n};
${actions.map((name) => `export const ${name} = action(async () => n, "${name}-j");`).join("\n")}`;
      const record = async (n: number, actions: string[], seq: number) =>
        (await issued(project({ later: later(n, actions), held: "keep" }), { seq })).prepared;
      const saved = await record(1, ["keep", "lib"], 0);
      const fresh = await record(2, ["keep", "lib"], 1);
      const removed = await record(2, ["keep"], 2);
      const omitted = await record(3, ["keep"], 3);
      const app = await mounted(saved);
      try {
        expect(await app.release(fresh)).toEqual({ failed: [], running: fresh.id });
        expect(rows("lib-j")).toEqual(new Map([[url("lib-j"), app.read("app/zlater.tsx", "lib")]]));
        // Removing the fresh instance's action, in place, gives the url back to the library.
        expect(await app.release(removed, fresh, [imageC, imageB])).toEqual({
          failed: [],
          running: removed.id,
        });
        expect(app.exactReload.resolveExactReload).not.toHaveBeenCalled();
        expect(rows("lib-j")).toEqual(new Map([[url("lib-j"), lib]]));
      } finally {
        app.close();
      }
      // A fresh instance whose code no longer registers the url leaves the library's.
      const again = await mounted(saved);
      try {
        expect(await again.release(omitted)).toEqual({ failed: [], running: omitted.id });
        expect(rows("lib-j")).toEqual(new Map([[url("lib-j"), lib]]));
      } finally {
        again.close();
        for (const name of ["keep-j", "lib-j"]) registry.delete(url(name));
      }
    });

    it("(k) a fresh module load that throws after registering an action leaves the predecessor's", async () => {
      const saved = (
        await issued(
          project({
            later: `import { action } from "@solidjs/router";
let n = 0;
n = 1;
export const save = action(async () => n, "save-k");`,
            held: "save",
          }),
          { seq: 0 },
        )
      ).prepared;
      const broken = (
        await issued(
          project({
            later: `import { action } from "@solidjs/router";
let n = 0;
n = 2;
export const save = action(async () => n, "save-k");
export const boom: unknown = JSON.parse("{");`,
            held: "save",
          }),
          { seq: 1 },
        )
      ).prepared;
      const app = await mounted(saved);
      try {
        const before = rows("save-k");
        expect(before.size).toBe(1);
        await app.release(broken).catch(() => undefined);
        expect(runningInterpretedRecord(app.facet)).toBe(saved.id);
        expect(rows("save-k")).toEqual(before);
      } finally {
        app.close();
        registry.delete(url("save-k"));
      }
    });

    it("(l) a first load that throws after registering over a library's url gives the url back", async () => {
      const lib = libraryAction("lib-l");
      const broken = (
        await issued(
          project({
            later: `import { action } from "@solidjs/router";
export const save = action(async () => 0, "lib-l");
export const boom: unknown = JSON.parse("{");`,
            held: "save",
          }),
          { seq: 0 },
        )
      ).prepared;
      history.replaceState(null, "", "/");
      const store = installClientExecution();
      const facet = store._$clientStore!;
      const host = document.createElement("div");
      document.body.append(host);
      let dispose = (): void => undefined;
      try {
        const cold = await install(broken, facet, { ref: store._$ref, library, importLibrary });
        defineInterpretedSlots(cold.successor, store, noPorts);
        try {
          dispose = web.render(
            () => store._$ref("app/main.tsx#App" as SlotId)({}) as Element,
            host,
          );
          solid.flush();
        } catch {
          // The load's failure reaches the render.
        }
        // Before the store ends: the failed load gave the url back when it failed.
        expect(rows("lib-l")).toEqual(new Map([[url("lib-l"), lib]]));
      } finally {
        dispose();
        store.dispose();
        host.remove();
        registry.delete(url("lib-l"));
      }
    });

    it("(m) a revert puts back a re-run's url that a disposed preview view registered and deleted", async () => {
      const later = (k: number) => `import { action } from "@solidjs/router";
export const save = action(async (n: number) => n + ${k}, "view-m");`;
      const saved = (await issued(project({ later: later(1), held: "save" }), { seq: 0 })).prepared;
      const edited = (await issued(project({ later: later(2), held: "save" }), { seq: 1 }))
        .prepared;
      const app = await mounted(saved);
      try {
        const save = app.read("app/zlater.tsx", "save");
        expect(app.preview(edited)).toBe("paints");
        // A preview-only view registers the url at render, under its own owner, and is disposed.
        solid.createRoot((disposeView) => {
          libraryAction("view-m");
          disposeView();
        });
        expect(rows("view-m")).toEqual(new Map());
        app.revert();
        expect(rows("view-m")).toEqual(new Map([[url("view-m"), save]]));
      } finally {
        app.close();
      }
      // The store's end gives the instance's urls back.
      expect(rows("view-m")).toEqual(new Map());
    });

    it("(n) the store's end gives a url the instance took over back to the library", async () => {
      const lib = libraryAction("lib-n");
      const saved = (
        await issued(
          project({
            later: `import { action } from "@solidjs/router";
export const save = action(async () => 0, "lib-n");`,
            held: "save",
          }),
          { seq: 0 },
        )
      ).prepared;
      const app = await mounted(saved);
      try {
        expect(rows("lib-n")).toEqual(
          new Map([[url("lib-n"), app.read("app/zlater.tsx", "save")]]),
        );
      } finally {
        app.close();
      }
      expect(rows("lib-n")).toEqual(new Map([[url("lib-n"), lib]]));
      registry.delete(url("lib-n"));
    });
  });

  it("correlates a re-evaluated native query through its owner unit's module-scope slot", async () => {
    const files = (body: string): Files => ({
      "app/server.ts": `"use server"; export async function load(key: string): Promise<string> { return key + "${body}"; }`,
      "app/main.tsx":
        'import { query } from "@solidjs/router"; import { load } from "./server"; const q = query(load, "q"); export default function App() { return <p>{typeof q}</p>; }',
    });
    const queryUse = (source: string): QueryUseRow => ({
      ownerSlot: "app/main.tsx#<module-scope>",
      emittedName: "_$q",
      publicQueryEmittedName: "_$qPublic",
      querySiteId: "site-q",
      queryId: "query-q",
      queryVersion: "v1",
      sourceServerReferenceId: source,
      routerKey: "q",
      contract: { arguments: { kind: "none" }, result: { kind: "string" } },
    });
    const transport = (source: string) =>
      ({
        declarations: [
          {
            def: "app/main.tsx#<module-scope>",
            nativeRouterQueryUses: [issuedQueryStub(queryUse(source))],
          },
        ],
        fileRemaps: new Map([["app/main.tsx", new Map([["q", "_$qPublic"]])]]),
        nativeServerIdentities: identitiesOf([queryUse(source)]),
      }) as unknown as Partial<EmitRevisionInput>;
    const before = await issued(files("-a"), { seq: 0, transport: transport("sr-load") });
    // The server edit is a callable change: the query's source gets a new server reference id.
    const next = await issued(files("-b"), { seq: 1, transport: transport("sr-load-2") });
    const main = (row: typeof before) => row.prepared.units.get("app/main.tsx")!;
    expect(main(next).id).not.toBe(main(before).id);
    const decl = moduleStatements(
      next.project.files.find((file) => file.path === "app/main.tsx")!.nf,
    ).find((node) => RouterServerQueryDecl.is(node))!;
    expect(main(next).unit.queries.map((row) => [row.declarationNodeId, row.callNodeId])).toEqual([
      [decl.id, RouterServerQueryDecl.call(decl).id],
    ]);
    const fakeQuery = (source: (...args: unknown[]) => unknown, key: string) =>
      Object.assign((...args: unknown[]) => source(...args), { key });
    const router = { query: fakeQuery };
    const library = {
      ...native,
      _$createGeneratedSolidServerReference: (
        id: string,
        _transport: string,
        invoke: (...args: unknown[]) => unknown,
      ) => Object.assign((...args: unknown[]) => invoke(...args), { id }),
    };
    const importLibrary = async (binding: SharedHostBinding) =>
      binding.specifier === "@solidjs/router" ? router : native;
    const correlated: string[] = [];
    const bound: string[] = [];
    const correlator = (tag: string) => (query: unknown) => {
      correlated.push(`${tag}:${(query as { key: string }).key}`);
      return async (...args: readonly unknown[]) => `${tag}:${String(args[0])}`;
    };
    const ports = (tag: string, slot: SlotId): InterpretedSlotPorts => ({
      ...noPorts,
      bindNativeRouterQuery: (plan) => {
        // The cold install binds the linked record; the loader binds it translated through the
        // patch's table, by source key.
        expect(plan).toMatchObject({
          ownerSlot: slot,
          queryId: "query-q",
          ...(tag === "a"
            ? { sourceServerReferenceId: "sr-load" }
            : { sourceCallableKey: keyOf("sr-load-2") }),
          routerKey: "q",
          arguments: { kind: "none" },
        });
        bound.push(`${tag}:${slot}`);
        return correlator(tag);
      },
    });
    const store = installClientExecution();
    const facet = store._$clientStore!;
    const cold = await install(before.prepared, facet, {
      ref: store._$ref,
      library,
      importLibrary,
    });
    defineInterpretedSlots(cold.successor, store, ports("a", moduleScopeSlot("app/main.tsx")));
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(
      () => store._$ref("app/main.tsx#App" as SlotId)({}) as Element,
      host,
    );
    const loader = createPatchLoader({
      initialImageId: imageA,
      libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== libraryHash,
      report: () => {},
      initialSlotHashes: slotKeysOf(cold.successor),
      moduleBroker: {
        importServed: async () => {
          throw new Error("an interpreted-only release imports nothing");
        },
      },
      beginNativeRouterQueryBindings: (_predecessor, _successor, affected) =>
        Object.freeze({
          binderFor: (slot: SlotId) => (plan: unknown) => {
            expect(affected.has(slot)).toBe(true);
            return ports("b", slot).bindNativeRouterQuery(plan);
          },
          touchedSlots: new Set<SlotId>(),
          commit() {},
          abort() {},
        }) as never,
    });
    try {
      expect(host.textContent).toBe("function");
      expect(correlated).toEqual(["a:q"]);
      const successor = await install(next.prepared, facet, {
        ref: store._$ref,
        library,
        importLibrary,
        correspondence: accepted(before.prepared, next.prepared),
      });
      const update = await applyReservedPatch(
        loader,
        patchManifest(imageB, imageA, next.prepared.id),
        successor.successor,
      );
      expect(update.failed).toEqual([]);
      update.commit();
      expect(loader.installedImageId).toBe(imageB);
      // Only the owner unit's module-scope slot binds the plan; the entry slot binds nothing.
      expect(bound).toEqual(["a:app/main.tsx#<module-scope>", "b:app/main.tsx#<module-scope>"]);
      expect(correlated).toEqual(["a:q", "b:q"]);
    } finally {
      loader.dispose();
      dispose();
      store.dispose();
      host.remove();
    }
  });

  describe("a component-scoped native query across an in-place update", () => {
    const files = (body: string, label: string): Files => ({
      "app/server.ts": `"use server"; export async function load(key: string): Promise<string> { return key + "${body}"; }`,
      "app/label.ts": `export const label = "${label}";`,
      "app/main.tsx":
        'import { query } from "@solidjs/router"; import { load } from "./server"; import { label } from "./label"; ' +
        'function Board() { const tasks = query(load, "Board"); return <p>{label}:{String(tasks.key)}</p>; } ' +
        "export default function App() { return <div><Board /><Board /></div>; }",
    });
    const transportOf = (source: string) => {
      const use: QueryUseRow = {
        ownerSlot: "app/main.tsx#Board",
        emittedName: "_$query_tasks$Board$2_0",
        publicQueryEmittedName: "tasks",
        querySiteId: "site-board",
        queryId: "query-board",
        queryVersion: "v1",
        sourceServerReferenceId: source,
        routerKey: "Board",
        contract: {
          arguments: { elements: [{ kind: "string" }] },
          result: { kind: "string" },
        },
      };
      return {
        declarations: [
          { def: "app/main.tsx#Board", nativeRouterQueryUses: [issuedQueryStub(use)] },
        ],
        fileRemaps: new Map(),
        nativeServerIdentities: identitiesOf([use]),
      } as unknown as Partial<EmitRevisionInput>;
    };
    const transport = transportOf("sr-load");
    /**
     * Run `before`, then update to `next` with the page's retained units, as the exchange delivers
     * them. Each binder tags the source its correlator returns; `built` lists every query made.
     */
    async function update(before: PreparedNfRecord, next: PreparedNfRecord) {
      const built: ((...args: unknown[]) => unknown)[] = [];
      const router = {
        query: (source: (...args: unknown[]) => unknown, key: string) => {
          const query = Object.assign((...args: unknown[]) => source(...args), { key });
          built.push(query);
          return query;
        },
      };
      const importLibrary = async (binding: SharedHostBinding) =>
        binding.specifier === "@solidjs/router" ? router : native;
      const correlated: string[] = [];
      const ports = (tag: string): InterpretedSlotPorts => ({
        ...noPorts,
        bindNativeRouterQuery: () => (query: unknown) => {
          correlated.push(`${tag}:${(query as { key: string }).key}`);
          return async (...args: readonly unknown[]) => `${tag}:${String(args[0])}`;
        },
      });
      const store = installClientExecution();
      const facet = store._$clientStore!;
      const cold = await installInterpreterInstance({
        kind: "application",
        ...delivered(before),
        library: liveServerLibrary,
        importLibrary,
        store: facet,
        ref: store._$ref,
      });
      defineInterpretedSlots(cold.successor, store, ports("a"));
      const host = document.createElement("div");
      document.body.append(host);
      const dispose = web.render(
        () => store._$ref("app/main.tsx#App" as SlotId)({}) as Element,
        host,
      );
      const loader = createPatchLoader({
        initialImageId: imageA,
        libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== libraryHash,
        report: () => {},
        initialSlotHashes: slotKeysOf(cold.successor),
        moduleBroker: {
          importServed: async () => {
            throw new Error("an interpreted-only release imports nothing");
          },
        },
        beginNativeRouterQueryBindings: () =>
          Object.freeze({
            binderFor: () => ports("b").bindNativeRouterQuery,
            touchedSlots: new Set<SlotId>(),
            commit() {},
            abort() {},
          }) as never,
      });
      try {
        solid.flush();
        const first = host.textContent;
        const retained = cold.units;
        const { recordId, record } = delivered(next);
        const units = new Map(
          [...next.units.values()]
            .filter((row) => !retained.has(row.id))
            .map((row) => [row.id, decodeNfUnitV1(row.bytes, { verify: "issuer" })]),
        );
        const successor = await installInterpreterInstance({
          kind: "application",
          recordId,
          record,
          units,
          retained,
          library: liveServerLibrary,
          importLibrary,
          store: facet,
          ref: store._$ref,
          correspondence: accepted(before, next),
        });
        const patched = await applyReservedPatch(
          loader,
          patchManifest(imageB, imageA, next.id),
          successor.successor,
        );
        expect(patched.failed).toEqual([]);
        patched.commit();
        solid.flush();
        return { first, text: host.textContent, built, correlated, read: await built.at(-1)!("x") };
      } finally {
        loader.dispose();
        dispose();
        store.dispose();
        host.remove();
      }
    }

    it("sends a read of the shared query to its source's server reference through the real binder", async () => {
      const { prepared } = await issued(files("-a", "one"), { seq: 0, transport });
      const store = installClientExecution(undefined, {
        releaseImageId: "b3:nested-read-image",
        identities: identityCellOf(prepared),
        invocation: {
          acceptServerReference: async () => {
            throw new Error("unexpected direct binding request");
          },
          installSolidServerFunctionClient: () => () => {},
        },
      });
      const calls: unknown[] = [];
      const binder = nativeRouterQueryBinderFor(store, (binding) => async (...args: unknown[]) => {
        calls.push([binding, ...args]);
        return "loaded";
      });
      const inner: ((...args: unknown[]) => unknown)[] = [];
      const mounted = await mountLive(
        prepared,
        store,
        { ...native, ...liveLibrary(inner) },
        { ...noPorts, bindNativeRouterQuery: (plan) => binder(plan) },
      );
      try {
        expect(inner).toHaveLength(1);
        await expect(Promise.resolve(inner[0]!("k"))).resolves.toBe("loaded");
        expect(calls).toEqual([[{ callableKey: keyOf("sr-load") }, "k"]]);
      } finally {
        mounted.dispose();
        store.dispose();
      }
    });

    describe("a re-landed unit whose transport rows are unchanged", () => {
      const HEADER = "app/header.tsx#Header" as SlotId;
      const failingHeader = `b3:${"f".repeat(32)}`;
      // `label` is read by nothing; `TITLE` is read by the ESM header through the module-scope record.
      const relanded = (label: string, base = "t", serverTag = ""): Files => ({
        "app/server.ts": `"use server"; export async function load(key: string): Promise<string> { return key + "${serverTag}"; } export async function other(key: string): Promise<string> { return key; }`,
        "app/main.tsx":
          'import { query } from "@solidjs/router"; import { withLiveRefresh } from "karst/reactive-data"; import { load, other } from "./server"; ' +
          `const label = "${label}"; const base = "${base}"; export const TITLE = base + "!"; const top = withLiveRefresh(query(other, "top")); ` +
          'function Board() { const tasks = query(load, "Board"); return <p>{String(tasks.key)}</p>; } ' +
          "export default function App() { return <div><span>{String(top.key)}</span><Board /><Board /></div>; }",
      });
      const use = (owner: string, name: string, emitted: string, source: string): QueryUseRow => ({
        ownerSlot: owner,
        emittedName: `_$${name}`,
        publicQueryEmittedName: emitted,
        querySiteId: `site-${name}`,
        queryId: `query-${name}`,
        queryVersion: `v-${name}`,
        sourceServerReferenceId: source,
        routerKey: name === "top" ? "top" : "Board",
        contract: { arguments: { elements: [{ kind: "string" }] }, result: { kind: "string" } },
      });
      const top = use("app/main.tsx#<module-scope>", "top", "_$topPublic", "sr-other");
      const board = use("app/main.tsx#Board", "board", "tasks", "sr-load");
      const relandedTransport = {
        declarations: [
          { def: "app/main.tsx#<module-scope>", nativeRouterQueryUses: [issuedQueryStub(top)] },
          { def: "app/main.tsx#Board", nativeRouterQueryUses: [issuedQueryStub(board)] },
        ],
        fileRemaps: new Map([["app/main.tsx", new Map([["top", "_$topPublic"]])]]),
        nativeServerIdentities: identitiesOf([top, board]),
      } as unknown as Partial<EmitRevisionInput>;
      const program = async (files: Files, seq: number) =>
        (await issued(files, { seq, transport: relandedTransport })).prepared;

      /**
       * Run `before` with the real query binders and an ESM header that reads `TITLE` from the
       * module-scope record; then patch to `next`. With `header`, the release's ESM half also writes
       * the header, as the compiler does for a reader of a changed interpreted value; `failing`
       * writes a body that throws at reveal.
       */
      async function patch(
        before: PreparedNfRecord,
        next: PreparedNfRecord,
        header?: "written" | "failing",
      ) {
        const store = installClientExecution(undefined, {
          releaseImageId: imageA,
          identities: identityCellOf(before),
          refresh: { open: () => ({ dispose() {} }) },
          invocation: {
            acceptServerReference: async () => {
              throw new Error("unexpected direct binding request");
            },
            installSolidServerFunctionClient: () => () => {},
          },
        });
        const facet = store._$clientStore!;
        const calls: unknown[] = [];
        const sourceBinder =
          (binding: { readonly callableKey: string }) =>
          async (...args: unknown[]) => {
            calls.push([referenceOf(binding.callableKey), ...args]);
            return "loaded";
          };
        const correlated: string[] = [];
        const counted =
          (bind: (plan: unknown) => (query: unknown) => unknown) => (plan: unknown) => {
            const correlate = bind(plan);
            return (query: unknown) => {
              correlated.push((plan as { queryId: string }).queryId);
              return correlate(query);
            };
          };
        const inner: { key: string; (...args: unknown[]): unknown }[] = [];
        const provided: unknown[] = [];
        const library = { ...native, ...liveLibrary(inner, provided) };
        const cold = await installInterpreterInstance({
          kind: "application",
          ...delivered(before),
          library: liveServerLibrary,
          importLibrary: async () => library,
          store: facet,
          ref: store._$ref,
        });
        defineInterpretedSlots(
          cold.successor,
          store,
          interpretedSlotPorts(
            {
              ...noPorts,
              bindNativeRouterQuery: counted(
                nativeRouterQueryBinderFor(store, sourceBinder as never) as never,
              ) as InterpretedSlotPorts["bindNativeRouterQuery"],
            },
            issuedIdentities.get(before.id),
          ),
        );
        const scope = moduleScopeSlot("app/main.tsx");
        const headerBody = () => {
          const record = (store._$ref(scope)({}) as () => Readonly<Record<string, unknown>>)();
          return `title ${String(record[moduleScopeBindingName("app/main.tsx", "TITLE")])}|`;
        };
        store._$define(HEADER, headerBody);
        const host = document.createElement("div");
        document.body.append(host);
        const dispose = web.render(
          () => [store._$ref(HEADER)({}), store._$ref("app/main.tsx#App" as SlotId)({})],
          host,
        );
        const affected: SlotId[][] = [];
        const loader = createPatchLoader({
          initialImageId: imageA,
          libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== libraryHash,
          report: () => {},
          initialSlotHashes: new Map([...slotKeysOf(cold.successor), [HEADER, imageA]]),
          moduleBroker: {
            importServed: async (ref, attribution) => ({
              default(client: typeof store) {
                client._$define(
                  attribution.slot!,
                  ref.hash === failingHeader
                    ? () => {
                        throw new Error("header successor failed");
                      }
                    : headerBody,
                );
              },
            }),
          },
          beginNativeRouterQueryBindings: (predecessor, successor, slots) => {
            affected.push([...slots]);
            const transaction = beginNativeRouterQueryBindings(
              store,
              sourceBinder as never,
              predecessor,
              successor,
              slots,
            );
            return Object.freeze({
              ...transaction,
              binderFor: (slot: SlotId) => counted(transaction.binderFor(slot) as never) as never,
              get touchedSlots() {
                return transaction.touchedSlots;
              },
              commit: () => transaction.commit(),
              abort: () => transaction.abort(),
            });
          },
        });
        const drivers = () =>
          (
            globalThis as unknown as Record<
              PropertyKey,
              { drivers: Set<{ owns(query: unknown): boolean }> } | undefined
            >
          )[LIVE_QUERY_PROVIDER_SYMBOL]!.drivers;
        solid.flush();
        const first = {
          text: host.textContent,
          boards: [...host.querySelectorAll("p")],
          inner: [...inner],
          correlated: [...correlated],
        };
        const { recordId, record } = delivered(next);
        const units = new Map(
          [...next.units.values()]
            .filter((row) => !cold.units.has(row.id))
            .map((row) => [row.id, decodeNfUnitV1(row.bytes, { verify: "issuer" })]),
        );
        const successor = await installInterpreterInstance({
          kind: "application",
          recordId,
          record,
          units,
          retained: cold.units,
          library: liveServerLibrary,
          importLibrary: async () => library,
          store: facet,
          ref: store._$ref,
          correspondence: accepted(before, next),
        });
        const esm =
          header === undefined
            ? []
            : [{ slot: HEADER, hash: header === "failing" ? failingHeader : imageB }];
        const patched = await applyReservedPatch(
          loader,
          patchManifest(imageB, imageA, next.id, esm),
          successor.successor,
        );
        expect(patched.failed).toEqual([]);
        let refusal: unknown;
        try {
          patched.commit();
        } catch (error) {
          refusal = error;
        }
        solid.flush();
        return {
          first,
          refusal,
          host,
          inner,
          provided,
          correlated,
          calls,
          affected,
          landed: patched.landed,
          loader,
          owners: (query: unknown) => [...drivers()].filter((driver) => driver.owns(query)).length,
          close: () => {
            loader.dispose();
            dispose();
            store.dispose();
            host.remove();
          },
        };
      }

      it("builds no query, correlates nothing and re-runs no Board for an unread const edit", async () => {
        const before = await program(relanded("one"), 0);
        const next = await program(relanded("two"), 1);
        expect(next.units.get("app/main.tsx")!.id).not.toBe(before.units.get("app/main.tsx")!.id);
        const run = await patch(before, next);
        try {
          expect(run.refusal).toBeUndefined();
          expect(run.first.text).toBe("title t!|topBoardBoard");
          expect(run.host.textContent).toBe("title t!|topBoardBoard");
          // The module-scope slot re-lands on the unit change; it binds nothing, so its adapters carry over.
          expect(run.landed).toContain(moduleScopeSlot("app/main.tsx"));
          expect(run.affected).toEqual([[]]);
          expect(run.inner).toEqual(run.first.inner);
          expect(run.correlated).toEqual(["query-top", "query-board"]);
          expect([...run.host.querySelectorAll("p")]).toEqual(run.first.boards);
          // The kept queries still answer through their sources, and the one live registration is kept.
          await expect(Promise.resolve(run.inner[1]!("k"))).resolves.toBe("loaded");
          expect(run.calls).toEqual([["sr-load", "k"]]);
          expect(run.owners(run.provided[0])).toBe(1);
        } finally {
          run.close();
        }
      });

      for (const [title, base, expected] of [
        ["the read export", "u", "u!"],
        ["a value the export reads", "v", "v!"],
      ] as const) {
        it(`shows an ESM reader the edited value of ${title} and keeps the query correlations`, async () => {
          const before = await program(relanded("one"), 0);
          // `TITLE` is edited directly, or changes because the `base` it reads changed.
          const files = relanded("one", base);
          const next = await program(
            title === "the read export"
              ? {
                  ...files,
                  "app/main.tsx": files["app/main.tsx"]!.replace(
                    'export const TITLE = base + "!"',
                    `export const TITLE = "${base}" + "!"`,
                  ),
                }
              : files,
            1,
          );
          const run = await patch(before, next, "written");
          try {
            expect(run.refusal).toBeUndefined();
            expect(run.host.textContent).toBe(`title ${expected}|topBoardBoard`);
            expect(run.correlated).toEqual(["query-top", "query-board"]);
            expect(run.inner).toEqual(run.first.inner);
            expect(run.affected).toEqual([[HEADER]]);
          } finally {
            run.close();
          }
        });
      }

      it("restores the old value and the old queries when the ESM half of the same edit fails at reveal", async () => {
        const before = await program(relanded("one"), 0);
        const next = await program(relanded("one", "u"), 1);
        const run = await patch(before, next, "failing");
        try {
          expect(run.refusal).toBeDefined();
          expect(run.loader.installedImageId).toBe(imageA);
          expect(run.host.textContent).toBe("title t!|topBoardBoard");
          expect(run.correlated).toEqual(["query-top", "query-board"]);
          await expect(Promise.resolve(run.inner[1]!("k"))).resolves.toBe("loaded");
          expect(run.calls).toEqual([["sr-load", "k"]]);
          expect(run.owners(run.provided[0])).toBe(1);
        } finally {
          run.close();
        }
      });
    });

    it("re-runs a component whose re-landed unit nothing else re-runs, so its new binding gets a value", async () => {
      // Only board.tsx re-lands; App's unit is retained and Board reads nothing changed, so only
      // its new query binding makes it re-run.
      const split = (label: string): Files => ({
        "app/server.ts": `"use server"; export async function load(key: string): Promise<string> { return key; }`,
        "app/board.tsx":
          `import { query } from "@solidjs/router"; import { load } from "./server"; const label = "${label}"; ` +
          'export function Board() { const tasks = query(load, "Board"); return <p>{String(tasks.key)}</p>; }',
        "app/main.tsx":
          'import { Board } from "./board"; export default function App() { return <div><Board /><Board /></div>; }',
      });
      const splitTransport = (source: string) => {
        const use: QueryUseRow = {
          ownerSlot: "app/board.tsx#Board",
          emittedName: "_$board",
          publicQueryEmittedName: "tasks",
          querySiteId: "site-board",
          queryId: "query-board",
          queryVersion: "v1",
          sourceServerReferenceId: source,
          routerKey: "Board",
          contract: {
            arguments: { elements: [{ kind: "string" }] },
            result: { kind: "string" },
          },
        };
        return {
          declarations: [
            { def: "app/board.tsx#Board", nativeRouterQueryUses: [issuedQueryStub(use)] },
          ],
          fileRemaps: new Map(),
          nativeServerIdentities: identitiesOf([use]),
        } as unknown as Partial<EmitRevisionInput>;
      };
      const before = (await issued(split("one"), { seq: 0, transport: splitTransport("sr-load") }))
        .prepared;
      // The query's source changes too, so the unit's transport cells and query binding are new.
      const next = (await issued(split("two"), { seq: 1, transport: splitTransport("sr-load-2") }))
        .prepared;
      expect(next.units.get("app/board.tsx")!.id).not.toBe(before.units.get("app/board.tsx")!.id);
      expect(next.units.get("app/main.tsx")!.id).toBe(before.units.get("app/main.tsx")!.id);
      const built: { key: string; (...args: unknown[]): unknown }[] = [];
      const router = liveLibrary(built);
      const importLibrary = async (binding: SharedHostBinding) =>
        binding.specifier === "@solidjs/router" ? router : native;
      const correlated: string[] = [];
      const ports = (tag: string): InterpretedSlotPorts => ({
        ...noPorts,
        bindNativeRouterQuery: () => (query: unknown) => {
          correlated.push(`${tag}:${(query as { key: string }).key}`);
          return async (...args: readonly unknown[]) => `${tag}:${String(args[0])}`;
        },
      });
      const store = installClientExecution();
      const facet = store._$clientStore!;
      const cold = await installInterpreterInstance({
        kind: "application",
        ...delivered(before),
        library: liveServerLibrary,
        importLibrary,
        store: facet,
        ref: store._$ref,
      });
      defineInterpretedSlots(cold.successor, store, ports("a"));
      const host = document.createElement("div");
      document.body.append(host);
      const dispose = web.render(
        () => store._$ref("app/main.tsx#App" as SlotId)({}) as Element,
        host,
      );
      const loader = createPatchLoader({
        initialImageId: imageA,
        libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== libraryHash,
        report: () => {},
        initialSlotHashes: slotKeysOf(cold.successor),
        moduleBroker: {
          importServed: async () => {
            throw new Error("an interpreted-only release imports nothing");
          },
        },
        beginNativeRouterQueryBindings: () =>
          Object.freeze({
            binderFor: () => ports("b").bindNativeRouterQuery,
            touchedSlots: new Set<SlotId>(),
            commit() {},
            abort() {},
          }) as never,
      });
      try {
        solid.flush();
        const { recordId, record } = delivered(next);
        const units = new Map(
          [...next.units.values()]
            .filter((row) => !cold.units.has(row.id))
            .map((row) => [row.id, decodeNfUnitV1(row.bytes, { verify: "issuer" })]),
        );
        const successor = await installInterpreterInstance({
          kind: "application",
          recordId,
          record,
          units,
          retained: cold.units,
          library: liveServerLibrary,
          importLibrary,
          store: facet,
          ref: store._$ref,
          correspondence: accepted(before, next),
        });
        const patched = await applyReservedPatch(
          loader,
          patchManifest(imageB, imageA, next.id),
          successor.successor,
        );
        expect(patched.failed).toEqual([]);
        patched.commit();
        solid.flush();
        expect(host.textContent).toBe("BoardBoard");
        // Both instances re-ran over the new binding: one new query, correlated once.
        expect(built).toHaveLength(2);
        expect(correlated).toEqual(["a:Board", "b:Board"]);
        await expect(Promise.resolve(built[1]!("k"))).resolves.toBe("b:k");
      } finally {
        loader.dispose();
        dispose();
        store.dispose();
        host.remove();
      }
    });

    it("re-makes the query bound to the new source when the server edit rebinds it", async () => {
      const before = (await issued(files("-a", "one"), { seq: 0, transport })).prepared;
      // A callable change: the query's source gets a new server reference id.
      const next = (
        await issued(files("-b", "one"), { seq: 1, transport: transportOf("sr-load-2") })
      ).prepared;
      expect(next.units.get("app/main.tsx")!.id).not.toBe(before.units.get("app/main.tsx")!.id);
      const run = await update(before, next);
      expect(run.first).toBe("one:Boardone:Board");
      // Two instances, one query per revision; the successor's is correlated by its own binder.
      expect(run.built).toHaveLength(2);
      expect(run.correlated).toEqual(["a:Board", "b:Board"]);
      expect(run.read).toBe("b:x");
    });

    it("keeps the one query when Board re-runs over its retained unit", async () => {
      const before = (await issued(files("-a", "one"), { seq: 0, transport })).prepared;
      const next = (await issued(files("-a", "two"), { seq: 1, transport })).prepared;
      expect(next.units.get("app/main.tsx")!.id).toBe(before.units.get("app/main.tsx")!.id);
      const run = await update(before, next);
      // Board re-ran (it reads the changed label); its unit and its query binding are unchanged.
      expect(run.text).toBe("two:Boardtwo:Board");
      expect(run.built).toHaveLength(1);
      expect(run.correlated).toEqual(["a:Board"]);
      expect(run.read).toBe("a:x");
    });
  });

  it("registers an interpreted withLiveRefresh query with the real binder: the wrapped query public, the inner query its provider", async () => {
    const { prepared } = await liveRecord();
    expect(
      prepared.units.get("app/main.tsx")!.unit.queries.map((row) => row.liveRefreshSlot),
    ).toEqual(["app/main.tsx#withLiveRefresh"]);
    expect(
      prepared.record.hostBindings.map((row) => `${row.specifier}#${row.exportName}`),
    ).toContain("karst/reactive-data#withLiveRefresh");
    const inner: unknown[] = [];
    const store = installClientExecution(undefined, {
      releaseImageId: "b3:live-image",
      identities: identityCellOf(prepared),
      refresh: { open: () => ({ dispose() {} }) },
      invocation: {
        acceptServerReference: async () => {
          throw new Error("unexpected direct binding request");
        },
        installSolidServerFunctionClient: () => () => {},
      },
    });
    const correlated: unknown[] = [];
    const binder = nativeRouterQueryBinderFor(store, () => async () => "loaded");
    const ports: InterpretedSlotPorts = {
      ...noPorts,
      bindNativeRouterQuery: (plan) => {
        const correlate = binder(plan);
        return (query: unknown) => {
          correlated.push(query);
          return correlate(query);
        };
      },
    };
    const provided: unknown[] = [];
    const mounted = await mountLive(prepared, store, liveLibrary(inner, provided), ports);
    try {
      expect(mounted.host.textContent).toBe("q");
      expect(inner).toHaveLength(1);
      // One correlation, of the wrapped query, which the binder registers for live refresh.
      expect(correlated).toHaveLength(1);
      const [wrapped] = correlated;
      expect(provided).toHaveLength(1);
      expect(wrapped).not.toBe(provided[0]);
      expect(
        managedLiveQueryCoordinatorFor(store)!.managedQueryIdentity(wrapped as never, []),
      ).toMatchObject({ queryId: "query-q", querySiteId: "site-q" });
      expect(
        managedLiveQueryCoordinatorFor(store)!.managedQueryIdentity(provided[0] as never, []),
      ).toBeUndefined();
      // The registration's provider query is the one withLiveRefresh wraps: the refresh driver owns it.
      const drivers = (
        globalThis as unknown as Record<
          PropertyKey,
          { drivers: Set<{ owns(query: unknown): boolean }> } | undefined
        >
      )[LIVE_QUERY_PROVIDER_SYMBOL]!.drivers;
      expect([...drivers].filter((driver) => driver.owns(provided[0]))).toHaveLength(1);
      expect([...drivers].some((driver) => driver.owns(wrapped))).toBe(false);
    } finally {
      mounted.dispose();
      store.dispose();
    }
  });

  it("shares one component-scoped withLiveRefresh query across instances and runs, correlated and registered once", async () => {
    const { project, prepared } = await issued(
      {
        "app/server.ts": `"use server"; export async function load(key: string): Promise<string> { return key; }`,
        "app/main.tsx":
          `import { createSignal } from "solid-js"; import { query } from "@solidjs/router"; import { withLiveRefresh } from "karst/reactive-data"; import { load } from "./server"; ` +
          `function Board() { const tasks = withLiveRefresh(query(load, "Board")); return <p>{tasks.key}</p>; } ` +
          `export default function App() { const [more, setMore] = createSignal(false); return <div><Board /><Board />{more() ? <Board /> : null}<button onClick={() => setMore(true)}>more</button></div>; }`,
      },
      {
        transport: (() => {
          const use: QueryUseRow = {
            ownerSlot: "app/main.tsx#Board",
            emittedName: "_$query_tasks$Board$2_0",
            publicQueryEmittedName: "tasks",
            querySiteId: "site-board",
            queryId: "query-board",
            queryVersion: "v1",
            sourceServerReferenceId: "sr-load",
            routerKey: "Board",
            contract: { arguments: { kind: "none" }, result: { kind: "string" } },
          };
          return {
            declarations: [
              { def: "app/main.tsx#Board", nativeRouterQueryUses: [issuedQueryStub(use)] },
            ],
            fileRemaps: new Map(),
            nativeServerIdentities: identitiesOf([use]),
          } as unknown as Partial<EmitRevisionInput>;
        })(),
      },
    );
    const statements = moduleStatements(
      project.files.find((file) => file.path === "app/main.tsx")!.nf,
    );
    const [row] = prepared.units.get("app/main.tsx")!.unit.queries;
    // The unit row names the declaration in Board's body; the wrapper is a module host binding.
    expect(statements.some((statement) => statement.id === row!.declarationNodeId)).toBe(false);
    expect(row).toMatchObject({
      queryId: "query-board",
      liveRefreshSlot: "app/main.tsx#withLiveRefresh",
    });
    const inner: unknown[] = [];
    const store = installClientExecution(undefined, {
      releaseImageId: "b3:live-image",
      identities: identityCellOf(prepared),
      refresh: { open: () => ({ dispose() {} }) },
      invocation: {
        acceptServerReference: async () => {
          throw new Error("unexpected direct binding request");
        },
        installSolidServerFunctionClient: () => () => {},
      },
    });
    const correlated: unknown[] = [];
    const bound: string[] = [];
    const binder = nativeRouterQueryBinderFor(store, () => async () => "loaded");
    const ports: InterpretedSlotPorts = {
      ...noPorts,
      bindNativeRouterQuery: (plan) => {
        bound.push((plan as { ownerSlot: string }).ownerSlot);
        const correlate = binder(plan);
        return (query: unknown) => {
          correlated.push(query);
          return correlate(query);
        };
      },
    };
    const provided: unknown[] = [];
    const mounted = await mountLive(
      prepared,
      store,
      { ...native, ...liveLibrary(inner, provided) },
      ports,
    );
    try {
      solid.flush();
      expect(mounted.host.querySelectorAll("p")).toHaveLength(2);
      mounted.host.querySelector("button")!.click();
      solid.flush();
      // Three instances over two runs: one declaration evaluation, one correlation, one registration.
      expect([...mounted.host.querySelectorAll("p")].map((p) => p.textContent)).toEqual([
        "Board",
        "Board",
        "Board",
      ]);
      expect(inner).toHaveLength(1);
      expect(correlated).toHaveLength(1);
      expect(bound).toEqual(["app/main.tsx#<module-scope>"]);
      const [wrapped] = correlated;
      expect(
        managedLiveQueryCoordinatorFor(store)!.managedQueryIdentity(wrapped as never, []),
      ).toMatchObject({ queryId: "query-board", querySiteId: "site-board" });
      const drivers = (
        globalThis as unknown as Record<
          PropertyKey,
          { drivers: Set<{ owns(query: unknown): boolean }> } | undefined
        >
      )[LIVE_QUERY_PROVIDER_SYMBOL]!.drivers;
      expect([...drivers].filter((driver) => driver.owns(provided[0]))).toHaveLength(1);
    } finally {
      mounted.dispose();
      store.dispose();
    }
  });

  describe("a component-scoped withLiveRefresh query reached from outside its module", () => {
    const BOARD =
      'import { query } from "@solidjs/router"; import { withLiveRefresh } from "karst/reactive-data"; import { load } from "./server"; ' +
      'export function Board() { const tasks = withLiveRefresh(query(load, "Board")); return <p>{String(tasks.key)}</p>; }';
    const SERVER = `"use server"; export async function load(key: string): Promise<string> { return key; }`;
    const boardTransport = (
      path: string,
      component: string,
      source = "sr-load",
      version = "v1",
    ) => {
      const use: QueryUseRow = {
        ownerSlot: `${path}#${component}`,
        emittedName: "_$board",
        publicQueryEmittedName: "tasks",
        querySiteId: "site-board",
        queryId: "query-board",
        queryVersion: version,
        sourceServerReferenceId: source,
        routerKey: component,
        contract: {
          arguments: { elements: [{ kind: "string" }] },
          result: { kind: "string" },
        },
      };
      return {
        declarations: [
          { def: `${path}#${component}`, nativeRouterQueryUses: [issuedQueryStub(use)] },
        ],
        fileRemaps: new Map(),
        nativeServerIdentities: identitiesOf([use]),
      } as unknown as Partial<EmitRevisionInput>;
    };
    /**
     * A client whose source binder answers like the server: each read's response names the live
     * binding, and the refresh connection it opens reports ready. Reads count per reference.
     */
    function liveClient(prepared: PreparedNfRecord) {
      let adapter: SolidServerFunctionClientAdapter | undefined;
      const connections: ((event: QueryRefreshEvent) => void)[] = [];
      const store = installClientExecution(undefined, {
        releaseImageId: imageA,
        identities: identityCellOf(prepared),
        refresh: {
          open: (_request, sink) => {
            connections.push(sink.publish);
            return { dispose() {} };
          },
        },
        invocation: {
          acceptServerReference: async () => {
            throw new Error("unexpected direct binding request");
          },
          installSolidServerFunctionClient: (installed) => {
            adapter = installed;
            return () => {
              adapter = undefined;
            };
          },
        },
      });
      const reads: unknown[] = [];
      const sourceBinder =
        (binding: { readonly callableKey: string }) =>
        async (...args: unknown[]) => {
          const serverReferenceId = referenceOf(binding.callableKey);
          reads.push([serverReferenceId, ...args]);
          const request = { id: serverReferenceId, meta: { method: "GET" as const } };
          const context = adapter!.responseHandler!.capture!(request);
          adapter!.responseHandler!.handle(
            new Response("loaded", { headers: { "x-karst-query-binding": "binding_a" } }),
            { ...request, args: [...args], context },
          );
          return "loaded";
        };
      const correlated: unknown[] = [];
      const binder = nativeRouterQueryBinderFor(store, sourceBinder as never);
      const ports: InterpretedSlotPorts = {
        ...noPorts,
        bindNativeRouterQuery: (plan) => {
          const correlate = binder(plan);
          return (query: unknown) => {
            correlated.push(query);
            return correlate(query);
          };
        },
      };
      return { store, ports, reads, correlated, connections };
    }
    /** A read of the wrapped query: it settles once the live binding the response named is ready. */
    async function readLive(client: ReturnType<typeof liveClient>, wrapped: unknown) {
      const pending = Promise.resolve((wrapped as (...args: unknown[]) => unknown)("k"));
      await vi.waitFor(() => expect(client.connections).toHaveLength(1));
      client.connections[0]!({ type: "ready", generation: 1 });
      return pending;
    }
    const providerOwners = (query: unknown) =>
      [
        ...(
          globalThis as unknown as Record<
            PropertyKey,
            { drivers: Set<{ owns(query: unknown): boolean }> } | undefined
          >
        )[LIVE_QUERY_PROVIDER_SYMBOL]!.drivers,
      ].filter((driver) => driver.owns(query)).length;

    it("correlates once when another module renders it twice, and a read succeeds", async () => {
      const { prepared } = await issued(
        {
          "app/server.ts": SERVER,
          "app/board.tsx": BOARD,
          "app/main.tsx":
            'import { Board } from "./board"; export default function App() { return <div><Board /><Board /></div>; }',
        },
        { transport: boardTransport("app/board.tsx", "Board") },
      );
      const client = liveClient(prepared);
      const inner: unknown[] = [];
      const provided: unknown[] = [];
      const mounted = await mountLive(
        prepared,
        client.store,
        { ...native, ...liveLibrary(inner, provided) },
        client.ports,
      );
      try {
        solid.flush();
        expect(mounted.host.textContent).toBe("BoardBoard");
        expect(inner).toHaveLength(1);
        expect(client.correlated).toHaveLength(1);
        expect(providerOwners(provided[0])).toBe(1);
        await expect(readLive(client, client.correlated[0])).resolves.toBe("loaded");
        expect(client.reads).toEqual([["sr-load", "k"]]);
      } finally {
        mounted.dispose();
        client.store.dispose();
      }
    });

    it("correlates the entry component's own wrapped query, rendered with no interpreted caller", async () => {
      const { prepared } = await issued(
        {
          "app/server.ts": SERVER,
          "app/main.tsx": BOARD.replace(
            "export function Board()",
            "export default function App()",
          ).replace('"Board"', '"App"'),
        },
        { transport: boardTransport("app/main.tsx", "App") },
      );
      const client = liveClient(prepared);
      const inner: unknown[] = [];
      const provided: unknown[] = [];
      const mounted = await mountLive(
        prepared,
        client.store,
        { ...native, ...liveLibrary(inner, provided) },
        client.ports,
      );
      try {
        solid.flush();
        expect(mounted.host.textContent).toBe("App");
        expect(client.correlated).toHaveLength(1);
        expect(providerOwners(provided[0])).toBe(1);
        await expect(readLive(client, client.correlated[0])).resolves.toBe("loaded");
      } finally {
        mounted.dispose();
        client.store.dispose();
      }
    });

    it("correlates the wrapped query again when an update re-runs its component over a re-landed unit", async () => {
      const board = (label: string) =>
        BOARD.replace(
          "export function Board()",
          `const label = "${label}"; export function Board()`,
        );
      const files = (label: string): Files => ({
        "app/server.ts": SERVER,
        "app/board.tsx": board(label),
        "app/main.tsx":
          'import { Board } from "./board"; export default function App() { return <div><Board /><Board /></div>; }',
      });
      const before = (
        await issued(files("one"), { seq: 0, transport: boardTransport("app/board.tsx", "Board") })
      ).prepared;
      // The query's source changes, so the re-landed unit binds its query again.
      const next = (
        await issued(files("two"), {
          seq: 1,
          transport: boardTransport("app/board.tsx", "Board", "sr-load-2", "v2"),
        })
      ).prepared;
      expect(next.units.get("app/main.tsx")!.id).toBe(before.units.get("app/main.tsx")!.id);
      asBodyEdit(next, "sr-load", "sr-load-2");
      const client = liveClient(before);
      const inner: unknown[] = [];
      const provided: unknown[] = [];
      const library = { ...native, ...liveLibrary(inner, provided) };
      const facet = client.store._$clientStore!;
      const cold = await installInterpreterInstance({
        kind: "application",
        ...delivered(before),
        library: liveServerLibrary,
        importLibrary: async () => library,
        store: facet,
        ref: client.store._$ref,
      });
      defineInterpretedSlots(
        cold.successor,
        client.store,
        interpretedSlotPorts(client.ports, issuedIdentities.get(before.id)),
      );
      const host = document.createElement("div");
      document.body.append(host);
      const dispose = web.render(
        () => client.store._$ref("app/main.tsx#App" as SlotId)({}) as Element,
        host,
      );
      const loader = createPatchLoader({
        initialImageId: imageA,
        libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== libraryHash,
        report: () => {},
        initialSlotHashes: slotKeysOf(cold.successor),
        moduleBroker: {
          importServed: async () => {
            throw new Error("an interpreted-only release imports nothing");
          },
        },
        beginNativeRouterQueryBindings: (predecessor, successor, affected) => {
          const transaction = beginNativeRouterQueryBindings(
            client.store,
            (() => async () => "loaded") as never,
            predecessor,
            successor,
            affected,
          );
          return Object.freeze({
            ...transaction,
            binderFor: (slot: SlotId) => {
              const bind = transaction.binderFor(slot);
              return ((plan: unknown) => {
                const correlate = bind(plan as never);
                return (query: unknown) => {
                  client.correlated.push(query);
                  return correlate(query);
                };
              }) as never;
            },
            get touchedSlots() {
              return transaction.touchedSlots;
            },
            commit: () => transaction.commit(),
            abort: () => transaction.abort(),
          });
        },
      });
      try {
        solid.flush();
        expect(client.correlated).toHaveLength(1);
        const { recordId, record } = delivered(next);
        const units = new Map(
          [...next.units.values()]
            .filter((row) => !cold.units.has(row.id))
            .map((row) => [row.id, decodeNfUnitV1(row.bytes, { verify: "issuer" })]),
        );
        const successor = await installInterpreterInstance({
          kind: "application",
          recordId,
          record,
          units,
          retained: cold.units,
          library: liveServerLibrary,
          importLibrary: async () => library,
          store: facet,
          ref: client.store._$ref,
          correspondence: accepted(before, next),
        });
        const patched = await applyReservedPatch(
          loader,
          patchManifest(imageB, imageA, next.id),
          successor.successor,
        );
        expect(patched.failed).toEqual([]);
        patched.commit();
        solid.flush();
        // The re-landed binding made one new wrapped query; the query it wraps is the one live registration.
        expect(inner).toHaveLength(2);
        expect(client.correlated).toHaveLength(2);
        expect(client.correlated[1]).not.toBe(client.correlated[0]);
        expect(provided).toHaveLength(2);
        expect(providerOwners(provided[1])).toBe(1);
        expect(providerOwners(provided[0])).toBe(0);
      } finally {
        loader.dispose();
        dispose();
        client.store.dispose();
        host.remove();
      }
    });
  });

  it("refuses a wrapped declaration whose unit query row names no live-refresh binding", async () => {
    const { prepared } = await liveRecord();
    const store = installClientExecution();
    const units = new Map(
      [...delivered(prepared).units].map(([id, decoded]) => [
        id,
        decoded.unit.path !== "app/main.tsx"
          ? decoded
          : {
              ...decoded,
              unit: {
                ...decoded.unit,
                queries: decoded.unit.queries.map(
                  ({ liveRefreshSlot: _liveRefreshSlot, ...row }) => row,
                ),
              },
            },
      ]),
    );
    const correlated: unknown[] = [];
    const ports: InterpretedSlotPorts = {
      ...noPorts,
      bindNativeRouterQuery: () => (query: unknown) => {
        correlated.push(query);
        return async () => "loaded";
      },
    };
    try {
      expect(
        causeOf(await initializeLive(prepared, store, liveLibrary([]), ports, units)),
      ).toMatchObject({
        code: "KST_INTERPRETER_EVALUATION_INVALID",
        message: expect.stringContaining("live-refresh wrapper lacks its installed binding row"),
      });
    } finally {
      store.dispose();
    }
  });

  it("refuses a live-refresh wrapper call that is not the bound withLiveRefresh export", async () => {
    // Two import rows of the one export, read through a getter that returns a new function each time.
    // The unit row names the second row, so the wrapper the declaration calls is not its bound value.
    const { prepared } = await liveRecord(
      'import { withLiveRefresh as other } from "karst/reactive-data"; export const alias = other; ',
    );
    const store = installClientExecution();
    const units = new Map(
      [...delivered(prepared).units].map(([id, decoded]) => [
        id,
        decoded.unit.path !== "app/main.tsx"
          ? decoded
          : {
              ...decoded,
              unit: {
                ...decoded.unit,
                queries: decoded.unit.queries.map((row) => ({
                  ...row,
                  liveRefreshSlot: "app/main.tsx#other",
                })),
              },
            },
      ]),
    );
    const namespace = Object.defineProperty({ query: liveLibrary([]).query }, "withLiveRefresh", {
      enumerable: true,
      get: () => (query: unknown) => withLiveRefresh(query as never),
    });
    const ports: InterpretedSlotPorts = {
      ...noPorts,
      bindNativeRouterQuery: () => () => async () => "loaded",
    };
    try {
      expect(causeOf(await initializeLive(prepared, store, namespace, ports, units))).toMatchObject(
        {
          code: "KST_INTERPRETER_EVALUATION_INVALID",
          message: expect.stringContaining("live-refresh wrapper differs from installed binding"),
        },
      );
    } finally {
      store.dispose();
    }
  });

  it("refuses a live-refresh wrapper row whose installed export is not a function", async () => {
    const { prepared } = await liveRecord();
    const store = installClientExecution();
    try {
      // The unit's stubs refuse before any correlator is bound.
      expect(
        causeOf(
          await refusalOfAsync(() =>
            initializeLive(
              prepared,
              store,
              { ...liveLibrary([]), withLiveRefresh: "not-a-function" },
              noPorts,
            ),
          ),
        ),
      ).toMatchObject({
        code: "KST_INTERPRETER_EVALUATION_INVALID",
        message: expect.stringContaining("live-refresh wrapper lacks installed binding evidence"),
      });
    } finally {
      store.dispose();
    }
  });
});

describe("an interpreted view placed by a re-running ESM parent", () => {
  const SHELL = "app/shell.tsx#Shell" as SlotId;
  const APP = "app/main.tsx#App" as SlotId;
  /** A component-local counter and a module-level cleanup log the test reads through the graph. */
  const COUNTER =
    'import { createSignal, onCleanup } from "solid-js"; export const log = { cleanups: 0 }; export default function App(props: { label: string }) { const [count, setCount] = createSignal(0); onCleanup(() => { log.cleanups += 1; }); return <section><p>{props.label}:{count()}</p><button onClick={() => setCount(count() + 1)}>add</button></section>; }';
  const site = (id: string) => ({
    id,
    nfId: `n-${id}`,
    decl: "Shell",
    span: [1, 0, 1, 10] as const,
  });
  const digest = (c: string) => `b3:${c.repeat(32)}`;

  /**
   * The ESM `Shell` as the compiler emits it: `<App label=.../>` is `_$at(_$ref(App), site)`, minted
   * per body run. `placed: false` renders something else, so the placement leaves the successor.
   */
  function shellBody(
    client: ReturnType<typeof installClientExecution>,
    label: string,
    placed = true,
  ) {
    return () => {
      if (!placed) return document.createElement("hr");
      const At = client._$at(
        client._$ref(APP) as (props: { label: string }) => unknown,
        site("s1") as never,
        "site",
      );
      return solid.createComponent(At as never, { label });
    };
  }

  /** One site called once per row with no row identity, as `labels.map(label => <App label={label}/>)`. */
  function rowsBody(client: ReturnType<typeof installClientExecution>, labels: readonly string[]) {
    return () => {
      const At = client._$at(
        client._$ref(APP) as (props: { label: string }) => unknown,
        site("s1") as never,
        "site",
      );
      return labels.map((label) => solid.createComponent(At as never, { label }));
    };
  }

  async function opened() {
    const { prepared } = await issued({ "app/main.tsx": COUNTER });
    const store = installClientExecution();
    const facet = store._$clientStore!;
    const cold = await install(prepared, facet, { ref: store._$ref });
    defineInterpretedSlots(cold.successor, store, noPorts);
    store._$define(SHELL, shellBody(store, "v1"));
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(() => store._$ref(SHELL)({}) as Element, host);
    const bodies = new Map<string, (client: typeof store) => unknown>([
      [digest("2"), (client) => shellBody(client, "v2")],
      [digest("3"), (client) => shellBody(client, "v3", false)],
      [
        digest("4"),
        () => () => {
          throw new Error("successor Shell failed");
        },
      ],
      [digest("5"), (client) => rowsBody(client, ["a", "b"])],
      [digest("6"), (client) => rowsBody(client, ["b"])],
    ]);
    const loader = createPatchLoader({
      initialImageId: imageA,
      libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== libraryHash,
      report: () => {},
      initialSlotHashes: new Map([...slotKeysOf(cold.successor), [SHELL, digest("1")]]),
      runningInterpretedRecord: () => runningInterpretedRecord(facet),
      moduleBroker: {
        importServed: async (ref) => ({
          default(client: typeof store) {
            client._$define(SHELL, bodies.get(ref.hash)!(client));
          },
        }),
      },
    });
    const cleanups = () =>
      (interpretedGraphOf(facet).handle.read("app/main.tsx", "log") as { cleanups: number })
        .cleanups;
    const close = () => {
      loader.dispose();
      dispose();
      store.dispose();
      host.remove();
    };
    return { prepared, store, host, loader, cleanups, close };
  }

  it("keeps the unchanged interpreted counter when an ESM-only patch re-runs the placing Shell", async () => {
    const { prepared, host, loader, cleanups, close } = await opened();
    try {
      expect(host.textContent).toBe("v1:0add");
      host.querySelector("button")!.click();
      solid.flush();
      expect(host.textContent).toBe("v1:1add");
      const button = host.querySelector("button");
      const update = await applyReservedPatch(
        loader,
        patchManifest(imageB, imageA, prepared.id, [{ slot: SHELL, hash: digest("2") }]),
      );
      expect(update.failed).toEqual([]);
      update.commit();
      solid.flush();
      expect(loader.installedImageId).toBe(imageB);
      // The successor Shell's prop reaches the kept view; its state and DOM are the same instance.
      expect(host.textContent).toBe("v2:1add");
      expect(host.querySelector("button")).toBe(button);
      expect(cleanups()).toBe(0);
      host.querySelector("button")!.click();
      solid.flush();
      expect(host.textContent).toBe("v2:2add");
    } finally {
      close();
    }
  });

  it("keeps the counter through a failed successor Shell: the restored predecessor reclaims the view", async () => {
    const { prepared, host, loader, cleanups, close } = await opened();
    try {
      host.querySelector("button")!.click();
      solid.flush();
      const failed = await applyReservedPatch(
        loader,
        patchManifest(imageB, imageA, prepared.id, [{ slot: SHELL, hash: digest("4") }]),
      );
      expect(() => failed.commit()).toThrow();
      solid.flush();
      expect(loader.installedImageId).toBe(imageA);
      expect(host.textContent).toBe("v1:1add");
      const retry = await applyReservedPatch(
        loader,
        patchManifest(imageB, imageA, prepared.id, [{ slot: SHELL, hash: digest("2") }]),
      );
      expect(retry.failed).toEqual([]);
      retry.commit();
      solid.flush();
      expect(host.textContent).toBe("v2:1add");
      expect(cleanups()).toBe(0);
    } finally {
      close();
    }
  });

  it("gives each call of one site its own view and never hands the first call's state to a later run", async () => {
    const { prepared, host, loader, cleanups, close } = await opened();
    try {
      const rows = await applyReservedPatch(
        loader,
        patchManifest(imageB, imageA, prepared.id, [{ slot: SHELL, hash: digest("5") }]),
      );
      expect(rows.failed).toEqual([]);
      rows.commit();
      solid.flush();
      expect(host.textContent).toBe("a:0addb:0add");
      host.querySelectorAll("button")[0]!.click();
      solid.flush();
      host.querySelectorAll("button")[1]!.click();
      solid.flush();
      host.querySelectorAll("button")[1]!.click();
      solid.flush();
      expect(host.textContent).toBe("a:1addb:2add");
      // Dropping the first row: the remaining call has no identity of its own, so it starts fresh.
      const shrunk = await applyReservedPatch(
        loader,
        patchManifest(imageC, imageB, prepared.id, [{ slot: SHELL, hash: digest("6") }]),
      );
      expect(shrunk.failed).toEqual([]);
      shrunk.commit();
      solid.flush();
      expect(host.textContent).toBe("b:0add");
      // The first call resumed the v1 view (same site, successor run); both row views are gone.
      expect(cleanups()).toBe(2);
    } finally {
      close();
    }
  });

  it("disposes the view of a placement the successor Shell no longer renders, once", async () => {
    const { prepared, host, loader, cleanups, close } = await opened();
    try {
      host.querySelector("button")!.click();
      solid.flush();
      expect(cleanups()).toBe(0);
      const update = await applyReservedPatch(
        loader,
        patchManifest(imageB, imageA, prepared.id, [{ slot: SHELL, hash: digest("3") }]),
      );
      expect(update.failed).toEqual([]);
      update.commit();
      solid.flush();
      expect(host.innerHTML).toBe("<hr>");
      expect(cleanups()).toBe(1);
      // Placing it again starts a fresh view: removed state never resurrects.
      const back = await applyReservedPatch(
        loader,
        patchManifest(imageC, imageB, prepared.id, [{ slot: SHELL, hash: digest("2") }]),
      );
      expect(back.failed).toEqual([]);
      back.commit();
      solid.flush();
      expect(host.textContent).toBe("v2:0add");
      expect(cleanups()).toBe(1);
    } finally {
      close();
    }
  });

  describe("an entry the in-place successor adds, mounted by a re-run ESM placement before the update commits", () => {
    // A route level swapping its component from `App` to a new module's entry: the ESM half
    // re-runs at reveal, after the graph applied the successor and before it commits.
    const HOME = "app/home.tsx#Home" as SlotId,
      OTHER = "app/other.tsx#Other" as SlotId;
    const RUNNING = { "app/main.tsx": "export default function App() { return <p>old</p>; }" };
    const NEXT = {
      "app/main.tsx":
        'import { Home } from "./home"; export default function App() { return <Home />; }',
      "app/home.tsx": "export function Home() { return <p>home</p>; }",
    };

    /** A document rendering ESM `Shell` (placing `App`) and ESM `Other`; a re-landed `Shell` places `Home`. */
    async function openedWithEntry() {
      const running = await issued(RUNNING);
      const next = await issued(NEXT, { seq: 1 });
      const store = installClientExecution();
      const facet = store._$clientStore!;
      const cold = await install(running.prepared, facet, { ref: store._$ref });
      defineInterpretedSlots(cold.successor, store, noPorts);
      store._$define(SHELL, () => store._$ref(APP)({}));
      store._$define(OTHER, () => "oldother");
      const host = document.createElement("div");
      document.body.append(host);
      const dispose = web.render(
        () => [store._$ref(SHELL)({}), store._$ref(OTHER)({})] as unknown as Element,
        host,
      );
      const reports: { readonly code: string }[] = [];
      const bodies = new Map<string, () => unknown>([
        [digest("7"), () => store._$ref(HOME)({})],
        [
          digest("8"),
          () => () => {
            throw new Error("successor Other failed");
          },
        ],
        [digest("9"), () => "other2"],
      ]);
      const loader = createPatchLoader({
        initialImageId: imageA,
        libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== libraryHash,
        report: (diagnostic) => {
          reports.push(diagnostic);
        },
        initialSlotHashes: new Map([
          ...slotKeysOf(cold.successor),
          [SHELL, digest("1")],
          [OTHER, digest("2")],
        ]),
        runningInterpretedRecord: () => runningInterpretedRecord(facet),
        moduleBroker: {
          importServed: async (ref, attribution) => ({
            default(client: typeof store) {
              client._$define(attribution.slot!, bodies.get(ref.hash)!);
            },
          }),
        },
      });
      const successor = async () =>
        (
          await install(next.prepared, facet, {
            ref: store._$ref,
            correspondence: accepted(running.prepared, next.prepared),
          })
        ).successor;
      const close = () => {
        loader.dispose();
        dispose();
        store.dispose();
        host.remove();
      };
      return { running, next, facet, host, loader, reports, successor, close };
    }

    it("renders the new entry and commits", async () => {
      const { next, facet, host, loader, successor, close } = await openedWithEntry();
      try {
        expect(host.textContent).toBe("oldoldother");
        const installed = await successor();
        expect(installed.replacesInstance).toBe(false);
        const handle = await applyReservedPatch(
          loader,
          patchManifest(imageB, imageA, next.prepared.id, [{ slot: SHELL, hash: digest("7") }]),
          installed,
        );
        expect(handle.failed).toEqual([]);
        handle.commit();
        solid.flush();
        expect(loader.installedImageId).toBe(imageB);
        expect(runningInterpretedRecord(facet)).toBe(next.prepared.id);
        expect(host.textContent).toBe("homeoldother");
      } finally {
        close();
      }
    });

    it("rolls back to last good when a sibling fails after it mounted, and a retry without the fault lands", async () => {
      const { running, next, facet, host, loader, reports, successor, close } =
        await openedWithEntry();
      try {
        const failed = await applyReservedPatch(
          loader,
          patchManifest(imageB, imageA, next.prepared.id, [
            { slot: SHELL, hash: digest("7") },
            { slot: OTHER, hash: digest("8") },
          ]),
          await successor(),
        );
        expect(failed.failed).toEqual([]);
        expect(() => failed.commit()).toThrow(/structural apply failure/);
        solid.flush();
        expect(loader.installedImageId).toBe(imageA);
        expect(runningInterpretedRecord(facet)).toBe(running.prepared.id);
        expect(host.textContent).toBe("oldoldother");
        // The interpreted instance did not stop: the revert never ran the successor-only entry.
        expect(reports.map((report) => report.code)).not.toContain(
          "KST_PROGRAM_CLIENT_RENDER_REFUSED",
        );
        const retry = await applyReservedPatch(
          loader,
          patchManifest(imageC, imageA, next.prepared.id, [
            { slot: SHELL, hash: digest("7") },
            { slot: OTHER, hash: digest("9") },
          ]),
          await successor(),
        );
        expect(retry.failed).toEqual([]);
        retry.commit();
        solid.flush();
        expect(loader.installedImageId).toBe(imageC);
        expect(runningInterpretedRecord(facet)).toBe(next.prepared.id);
        expect(host.textContent).toBe("homeother2");
      } finally {
        close();
        solid.resetErrorHalt();
      }
    });
  });
});

describe("cross-host stubs from unit rows", () => {
  const files = (saveBody = "n"): Files => ({
    "app/server.ts": `export async function save(n: number) { "use server"; return ${saveBody}; } export async function ping() { "use server"; return 2; }`,
    "app/main.tsx":
      'import { save } from "./server"; export default function App() { return <button id="save" onClick={() => void save(1)}>save</button>; }',
    "app/other.tsx":
      'import { ping } from "./server"; export function Other() { return <button id="ping" onClick={() => void ping()}>ping</button>; }',
  });
  const stub = issuedOperationStub;
  /** The compiler's admitted transport: a changed server function gets a new server reference id. */
  const transportOf = (saveId: string) =>
    ({
      declarations: [
        {
          def: "app/server.ts#<module-scope>",
          admittedServerUses: [stub("save"), stub("ping")],
        },
      ],
      fileRemaps: new Map([
        ["app/main.tsx", new Map([["save", "_$save"]])],
        ["app/other.tsx", new Map([["ping", "_$ping"]])],
      ]),
      // A body edit keeps `save`'s callable key; only the release's reference changes.
      nativeServerIdentities: identitiesOf(
        [],
        [
          ["save", saveId],
          ["ping", "sr-ping"],
        ],
      ),
    }) as unknown as Partial<EmitRevisionInput>;
  /** Operation binders that tag every stub with the binder generation that created it. */
  function binders(log: string[]) {
    return (tag: string) => (binding: unknown) => {
      // A cold install binds the linked record; the loader binds it by source key, through the
      // patch's table.
      const row = binding as { serverReferenceId?: string; callableKey?: string };
      const id = row.serverReferenceId ?? referenceOf(row.callableKey!);
      log.push(`bind:${id}:${tag}`);
      return async (...args: unknown[]) => {
        log.push(`call:${id}:${tag}:${JSON.stringify(args)}`);
        return tag;
      };
    };
  }

  it("builds every operation stub from the units' rows and calls the server through it", async () => {
    const { prepared } = await issued(files(), { transport: transportOf("sr-save") });
    expect(
      prepared.units.get("app/main.tsx")!.unit.crossHost.map((row) => [row.localName, row.call]),
    ).toEqual([["save", { kind: "operation", serverReferenceId: "sr-save" }]]);
    const log: string[] = [];
    const store = installClientExecution();
    const { successor } = await install(prepared, store._$clientStore!, {
      ref: store._$ref,
    });
    expect([...successor.slots.keys()].sort()).toEqual([
      "app/main.tsx#<module-scope>",
      "app/main.tsx#App",
      "app/other.tsx#<module-scope>",
      "app/other.tsx#Other",
      "app/server.ts#<module-scope>",
    ]);
    // Nothing is bound before a slot registers.
    expect(log).toEqual([]);
    defineInterpretedSlots(successor, store, {
      ...noPorts,
      bindServerOperation: binders(log)("cold"),
    });
    expect([...log].sort()).toEqual([
      "bind:sr-ping:cold",
      "bind:sr-ping:cold",
      "bind:sr-save:cold",
      "bind:sr-save:cold",
    ]);
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(
      () => [
        store._$ref("app/main.tsx#App" as SlotId)({}),
        store._$ref("app/other.tsx#Other" as SlotId)({}),
      ],
      host,
    );
    try {
      log.length = 0;
      host.querySelector<HTMLButtonElement>("#save")!.click();
      host.querySelector<HTMLButtonElement>("#ping")!.click();
      await Promise.resolve();
      expect(log).toEqual(["call:sr-save:cold:[1]", "call:sr-ping:cold:[]"]);
    } finally {
      dispose();
      store.dispose();
      host.remove();
    }
  });

  it("gives a caller unit whose rows changed new stubs at apply and keeps an unchanged unit's stubs", async () => {
    const before = (await issued(files(), { transport: transportOf("sr-save") })).prepared;
    const after = (await issued(files("n + 1"), { transport: transportOf("sr-save-2") })).prepared;
    const id = (prepared: PreparedNfRecord, path: string) => prepared.units.get(path)!.id;
    expect(id(after, "app/main.tsx")).not.toBe(id(before, "app/main.tsx"));
    expect(id(after, "app/other.tsx")).toBe(id(before, "app/other.tsx"));
    const log: string[] = [];
    const bind = binders(log);
    const store = installClientExecution();
    const facet = store._$clientStore!;
    const cold = await install(before, facet, { ref: store._$ref });
    defineInterpretedSlots(cold.successor, store, {
      ...noPorts,
      bindServerOperation: bind("cold"),
    });
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(
      () => [
        store._$ref("app/main.tsx#App" as SlotId)({}),
        store._$ref("app/other.tsx#Other" as SlotId)({}),
      ],
      host,
    );
    const loader = createPatchLoader({
      initialImageId: imageA,
      libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== libraryHash,
      report: () => {},
      initialSlotHashes: slotKeysOf(cold.successor),
      admittedServerOperationBinder: bind("patch") as never,
      moduleBroker: {
        importServed: async () => {
          throw new Error("an interpreted-only release imports nothing");
        },
      },
    });
    try {
      log.length = 0;
      const successor = await install(after, facet, {
        ref: store._$ref,
        correspondence: accepted(before, after),
      });
      const handle = await applyReservedPatch(
        loader,
        patchManifest(imageB, imageA, after.id),
        successor.successor,
      );
      expect(handle.failed).toEqual([]);
      // The changed caller and server units re-register; the unchanged `other` unit binds nothing.
      expect([...log].sort()).toEqual([
        "bind:sr-ping:patch",
        "bind:sr-save-2:patch",
        "bind:sr-save-2:patch",
      ]);
      handle.commit();
      expect(loader.slotHashes.get(moduleScopeSlot("app/other.tsx"))).toBe(
        id(before, "app/other.tsx"),
      );
      expect(loader.slotHashes.get(moduleScopeSlot("app/main.tsx"))).toBe(
        id(after, "app/main.tsx"),
      );
      log.length = 0;
      host.querySelector<HTMLButtonElement>("#save")!.click();
      host.querySelector<HTMLButtonElement>("#ping")!.click();
      await Promise.resolve();
      expect(log).toEqual(["call:sr-save-2:patch:[1]", "call:sr-ping:cold:[]"]);
    } finally {
      loader.dispose();
      dispose();
      store.dispose();
      host.remove();
    }
  });

  it("binds an agent preview's new server call through its transport, releases it at every end, and a release after it binds its own", async () => {
    const saved = (await issued(files(), { transport: transportOf("sr-save") })).prepared;
    // The candidate's caller unit also calls `ping`: a transport row the saved record lacks.
    const candidate = (
      await issued(
        {
          ...files(),
          "app/main.tsx":
            'import { save, ping } from "./server"; export default function App() { return <div><button id="save" onClick={() => void save(1)}>save</button><button id="extra" onClick={() => void ping()}>extra</button></div>; }',
        },
        {
          transport: {
            ...transportOf("sr-save"),
            fileRemaps: new Map([
              [
                "app/main.tsx",
                new Map([
                  ["save", "_$save"],
                  ["ping", "_$ping"],
                ]),
              ],
              ["app/other.tsx", new Map([["ping", "_$ping"]])],
            ]),
          } as unknown as Partial<EmitRevisionInput>,
        },
      )
    ).prepared;
    const log: string[] = [];
    const bind = binders(log);
    const store = installClientExecution();
    const facet = store._$clientStore!;
    const cold = await install(saved, facet, { ref: store._$ref });
    defineInterpretedSlots(cold.successor, store, {
      ...noPorts,
      bindServerOperation: bind("cold"),
    });
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(
      () => [
        store._$ref("app/main.tsx#App" as SlotId)({}),
        store._$ref("app/other.tsx#Other" as SlotId)({}),
      ],
      host,
    );
    /** Each transport the previews open, by tag: its slots, then its commit and abort. */
    const transports: string[] = [];
    const bindTransport = (tag: string) => (slots: ReadonlySet<SlotId>) => {
      transports.push(`open:${tag}:${[...slots].join(",")}`);
      return {
        portsFor: () => ({ ...noPorts, bindServerOperation: bind(tag) }),
        commit: () => void transports.push(`commit:${tag}`),
        abort: () => void transports.push(`abort:${tag}`),
      };
    };
    const click = async (...ids: readonly string[]) => {
      log.length = 0;
      for (const id of ids) host.querySelector<HTMLButtonElement>(`#${id}`)!.click();
      await Promise.resolve();
      return [...log];
    };
    const loader = createPatchLoader({
      initialImageId: imageA,
      libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== libraryHash,
      report: () => {},
      initialSlotHashes: slotKeysOf(cold.successor),
      admittedServerOperationBinder: bind("patch") as never,
      moduleBroker: {
        importServed: async () => {
          throw new Error("an interpreted-only release imports nothing");
        },
      },
    });
    try {
      // A candidate unit with a new transport row refuses without a transport to bind it.
      expect(() =>
        previewInterpretedCandidate({ store: facet, ...previewOf(saved, candidate, "e0") }),
      ).toThrow(/cannot bind a preview's transport cells/);
      expect(host.querySelector("#extra")).toBeNull();

      log.length = 0;
      previewInterpretedCandidate({
        store: facet,
        ...previewOf(saved, candidate, "e1"),
        bindTransport: bindTransport("p1"),
      });
      solid.flush();
      // Only the changed caller unit binds, through the preview's ports; `other` keeps its stubs.
      expect(transports).toEqual(["open:p1:app/main.tsx#<module-scope>", "commit:p1"]);
      expect([...log].sort()).toEqual(["bind:sr-ping:p1", "bind:sr-save:p1"]);
      // `extra` reads `ping` first: its call serves `other` too until the revert drops it.
      expect(await click("save", "extra", "ping")).toEqual([
        "call:sr-save:p1:[1]",
        "call:sr-ping:p1:[]",
        "call:sr-ping:cold:[]",
      ]);

      // A later preview ends the first's transport before opening its own; a revert ends it.
      previewInterpretedCandidate({
        store: facet,
        ...previewOf(saved, candidate, "e1"),
        bindTransport: bindTransport("p2"),
      });
      expect(transports.slice(2)).toEqual([
        "abort:p1",
        "open:p2:app/main.tsx#<module-scope>",
        "commit:p2",
      ]);
      revertClientPreview(facet, "e1");
      solid.flush();
      expect(transports.slice(5)).toEqual(["abort:p2"]);
      expect(host.querySelector("#extra")).toBeNull();
      // The saved caller sends through its own stub again.
      expect(await click("save", "ping")).toEqual([
        "call:sr-save:cold:[1]",
        "call:sr-ping:cold:[]",
      ]);

      // A release of the candidate over an open preview ends it and binds its own stubs.
      previewInterpretedCandidate({
        store: facet,
        ...previewOf(saved, candidate, "e2"),
        bindTransport: bindTransport("p3"),
      });
      log.length = 0;
      const successor = await install(candidate, facet, {
        ref: store._$ref,
        correspondence: accepted(saved, candidate),
      });
      const handle = await applyReservedPatch(
        loader,
        patchManifest(imageB, imageA, candidate.id),
        successor.successor,
      );
      expect(handle.failed).toEqual([]);
      expect([...log].sort()).toEqual(["bind:sr-ping:patch", "bind:sr-save:patch"]);
      handle.commit();
      solid.flush();
      expect(transports.slice(6)).toEqual([
        "open:p3:app/main.tsx#<module-scope>",
        "commit:p3",
        "abort:p3",
      ]);
      revertClientPreview(facet);
      expect(transports).toHaveLength(9);
      expect(await click("save", "extra", "ping")).toEqual([
        "call:sr-save:patch:[1]",
        "call:sr-ping:patch:[]",
        "call:sr-ping:cold:[]",
      ]);
    } finally {
      loader.dispose();
      dispose();
      store.dispose();
      host.remove();
    }
  });

  // Solid's `action(function* ...)`, declared at module level and in the component: each runs its
  // generator through solid-js's own `action`, and each `yield` of a server call waits on the stub.
  it("runs a core action declared at module level and in a component, yielding server calls", async () => {
    const core = {
      ...files(),
      "app/main.tsx": `import { action, createOptimistic, createSignal } from "solid-js";
import { save } from "./server";
const add = action(function* (n: number) {
  const first = yield save(n);
  return yield save(first + 1);
});
export default function App() {
  const [saving, setSaving] = createOptimistic(false);
  const [result, setResult] = createSignal(0);
  const mark = action(function* (n: number) {
    setSaving(true);
    yield save(n);
  });
  return (
    <div>
      <button id="save" onClick={() => add(1).then(setResult)}>{String(result())}</button>
      <button id="mark" onClick={() => mark(5)}>{saving() ? "saving" : "idle"}</button>
    </div>
  );
}`,
    };
    const { prepared } = await issued(core, { transport: transportOf("sr-save") });
    const log: string[] = [];
    const waits: (() => void)[] = [];
    const store = installClientExecution();
    const { successor } = await install(prepared, store._$clientStore!, { ref: store._$ref });
    defineInterpretedSlots(successor, store, {
      ...noPorts,
      bindServerOperation: (binding) => async (n: unknown) => {
        log.push(
          `call:${(binding as { serverReferenceId: string }).serverReferenceId}:${JSON.stringify(n)}`,
        );
        // `mark`'s call waits until the test releases it, so its optimistic flag shows meanwhile.
        if (n === 5) await new Promise<void>((resolve) => waits.push(resolve));
        return n;
      },
    });
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(() => [store._$ref("app/main.tsx#App" as SlotId)({})], host);
    const button = (id: string) => host.querySelector<HTMLButtonElement>(`#${id}`)!;
    try {
      button("save").click();
      await vi.waitFor(() => expect(button("save").textContent).toBe("2"));
      expect(log).toEqual(["call:sr-save:1", "call:sr-save:2"]);
      button("mark").click();
      await vi.waitFor(() => expect(button("mark").textContent).toBe("saving"));
      expect(log.at(-1)).toBe("call:sr-save:5");
      waits.shift()!();
      await vi.waitFor(() => expect(button("mark").textContent).toBe("idle"));
    } finally {
      dispose();
      store.dispose();
      host.remove();
    }
  });

  // The rejection is thrown into the interpreted generator at its `yield` (Solid's `it.throw`); the
  // body does not catch it, so the action's promise rejects to its caller and the guess reverts.
  it("rejects a core action's caller when its server call rejects, and reverts its optimistic flag", async () => {
    const core = {
      ...files(),
      "app/main.tsx": `import { action, createOptimistic, createSignal } from "solid-js";
import { save } from "./server";
export default function App() {
  const [saving, setSaving] = createOptimistic(false);
  const [failure, setFailure] = createSignal("none");
  const mark = action(function* (n: number) {
    setSaving(true);
    yield save(n);
    setFailure("unreached");
  });
  return (
    <button id="mark" onClick={() => mark(5).catch((error: Error) => setFailure(error.message))}>
      {saving() ? "saving" : failure()}
    </button>
  );
}`,
    };
    const { prepared } = await issued(core, { transport: transportOf("sr-save") });
    const waits: (() => void)[] = [];
    const store = installClientExecution();
    const { successor } = await install(prepared, store._$clientStore!, { ref: store._$ref });
    defineInterpretedSlots(successor, store, {
      ...noPorts,
      bindServerOperation: () => async () => {
        await new Promise<void>((resolve) => waits.push(resolve));
        throw new Error("refused");
      },
    });
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(() => [store._$ref("app/main.tsx#App" as SlotId)({})], host);
    const button = host.querySelector<HTMLButtonElement>("#mark")!;
    try {
      button.click();
      await vi.waitFor(() => expect(button.textContent).toBe("saving"));
      waits.shift()!();
      await vi.waitFor(() => expect(button.textContent).toBe("refused"));
    } finally {
      dispose();
      store.dispose();
      host.remove();
    }
  });

  it("dispatches one server entry imported by two caller units through each caller's own stub", async () => {
    const both = {
      ...files(),
      "app/other.tsx":
        'import { save } from "./server"; export function Other() { return <button id="ping" onClick={() => void save(2)}>ping</button>; }',
    };
    const transport = {
      declarations: [
        {
          def: "app/server.ts#<module-scope>",
          admittedServerUses: [stub("save"), stub("ping")],
        },
      ],
      fileRemaps: new Map([
        ["app/main.tsx", new Map([["save", "_$save"]])],
        ["app/other.tsx", new Map([["save", "_$save"]])],
      ]),
      nativeServerIdentities: identitiesOf(
        [],
        [
          ["save", "sr-save"],
          ["ping", "sr-ping"],
        ],
      ),
    } as unknown as Partial<EmitRevisionInput>;
    const { prepared } = await issued(both, { transport });
    const log: string[] = [];
    let units = 0;
    const store = installClientExecution();
    const { successor } = await install(prepared, store._$clientStore!, {
      ref: store._$ref,
    });
    // Each unit's stubs carry their own tag, so a call shows which row's cell it went through.
    defineInterpretedSlots(successor, store, {
      ...noPorts,
      bindServerOperation: (binding) => binders(log)(`unit${String(++units)}`)(binding),
    });
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(
      () => [
        store._$ref("app/main.tsx#App" as SlotId)({}),
        store._$ref("app/other.tsx#Other" as SlotId)({}),
      ],
      host,
    );
    const errors: unknown[] = [];
    const onError = (event: ErrorEvent) => {
      errors.push(event.error);
      event.preventDefault();
    };
    window.addEventListener("error", onError);
    try {
      log.length = 0;
      host.querySelector<HTMLButtonElement>("#save")!.click();
      host.querySelector<HTMLButtonElement>("#ping")!.click();
      await Promise.resolve();
      expect(errors).toEqual([]);
      expect(log.map((row) => row.replace(/:unit\d+:/u, ":"))).toEqual([
        "call:sr-save:[1]",
        "call:sr-save:[2]",
      ]);
      // The two calls went through two distinct stubs.
      expect(new Set(log.map((row) => row.split(":")[2])).size).toBe(2);
    } finally {
      window.removeEventListener("error", onError);
      dispose();
      store.dispose();
      host.remove();
    }
  });

  it("refuses a host cell that serves two server entries", async () => {
    const { prepared } = await issued(files(), { transport: transportOf("sr-save") });
    const calls: string[] = [];
    const shared = async (...args: unknown[]) => {
      calls.push(JSON.stringify(args));
    };
    const store = installClientExecution();
    const { successor } = await install(prepared, store._$clientStore!, {
      ref: store._$ref,
    });
    defineInterpretedSlots(successor, store, { ...noPorts, bindServerOperation: () => shared });
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(
      () => [
        store._$ref("app/main.tsx#App" as SlotId)({}),
        store._$ref("app/other.tsx#Other" as SlotId)({}),
      ],
      host,
    );
    const errors: unknown[] = [];
    const onError = (event: ErrorEvent) => {
      errors.push(event.error);
      event.preventDefault();
    };
    window.addEventListener("error", onError);
    try {
      host.querySelector<HTMLButtonElement>("#save")!.click();
      host.querySelector<HTMLButtonElement>("#ping")!.click();
      await Promise.resolve();
      expect(calls).toEqual(["[1]"]);
      expect(errors).toEqual([
        expect.objectContaining({
          code: "KST_INTERPRETER_EVALUATION_INVALID",
          message: expect.stringMatching(
            /cross-host cell of server:app\/server\.ts#save@.* resolved for server:app\/server\.ts#ping@/u,
          ),
        }),
      ]);
    } finally {
      window.removeEventListener("error", onError);
      dispose();
      store.dispose();
      host.remove();
    }
  });

  it("calls a kept server entry through the re-landed caller's kept stub after an in-place update", async () => {
    // A body-only caller edit keeps the server reference id but re-lands the caller's unit; its
    // transport rows are unchanged, so it keeps its stub and the next call must not refuse.
    const before = (await issued(files(), { transport: transportOf("sr-save") })).prepared;
    const after = (
      await issued(
        {
          ...files(),
          "app/main.tsx": files()["app/main.tsx"]!.replace(">save</button>", ">store</button>"),
        },
        { transport: transportOf("sr-save") },
      )
    ).prepared;
    const id = (prepared: PreparedNfRecord, path: string) => prepared.units.get(path)!.id;
    expect(id(after, "app/main.tsx")).not.toBe(id(before, "app/main.tsx"));
    expect(id(after, "app/server.ts")).toBe(id(before, "app/server.ts"));
    const log: string[] = [];
    const bind = binders(log);
    const store = installClientExecution();
    const facet = store._$clientStore!;
    const cold = await install(before, facet, { ref: store._$ref });
    defineInterpretedSlots(cold.successor, store, {
      ...noPorts,
      bindServerOperation: bind("cold"),
    });
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(
      () => [
        store._$ref("app/main.tsx#App" as SlotId)({}),
        store._$ref("app/other.tsx#Other" as SlotId)({}),
      ],
      host,
    );
    const loader = createPatchLoader({
      initialImageId: imageA,
      libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== libraryHash,
      report: () => {},
      initialSlotHashes: slotKeysOf(cold.successor),
      admittedServerOperationBinder: bind("patch") as never,
      moduleBroker: {
        importServed: async () => {
          throw new Error("an interpreted-only release imports nothing");
        },
      },
    });
    const errors: unknown[] = [];
    const onError = (event: ErrorEvent) => {
      errors.push(event.error);
      event.preventDefault();
    };
    window.addEventListener("error", onError);
    try {
      host.querySelector<HTMLButtonElement>("#save")!.click();
      await Promise.resolve();
      const successor = await install(after, facet, {
        ref: store._$ref,
        correspondence: accepted(before, after),
      });
      log.length = 0;
      const handle = await applyReservedPatch(
        loader,
        patchManifest(imageB, imageA, after.id),
        successor.successor,
      );
      expect(handle.failed).toEqual([]);
      handle.commit();
      expect(host.querySelector("#save")!.textContent).toBe("store");
      expect(log).toEqual([]);
      host.querySelector<HTMLButtonElement>("#save")!.click();
      await Promise.resolve();
      expect(errors).toEqual([]);
      expect(log).toEqual(["call:sr-save:cold:[1]"]);
    } finally {
      window.removeEventListener("error", onError);
      loader.dispose();
      dispose();
      store.dispose();
      host.remove();
    }
  });

  it("keeps every importer's stubs for a server body edit", async () => {
    // The body edit keeps the server reference id: only the callers' cross-host entry ids move.
    const before = (await issued(files(), { transport: transportOf("sr-save") })).prepared;
    const after = (await issued(files("n + 1"), { transport: transportOf("sr-save") })).prepared;
    const id = (prepared: PreparedNfRecord, path: string) => prepared.units.get(path)!.id;
    expect(id(after, "app/main.tsx")).not.toBe(id(before, "app/main.tsx"));
    const log: string[] = [];
    const bind = binders(log);
    const store = installClientExecution();
    const facet = store._$clientStore!;
    const cold = await install(before, facet, { ref: store._$ref });
    defineInterpretedSlots(cold.successor, store, {
      ...noPorts,
      bindServerOperation: bind("cold"),
    });
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(
      () => [
        store._$ref("app/main.tsx#App" as SlotId)({}),
        store._$ref("app/other.tsx#Other" as SlotId)({}),
      ],
      host,
    );
    const loader = createPatchLoader({
      initialImageId: imageA,
      libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== libraryHash,
      report: () => {},
      initialSlotHashes: slotKeysOf(cold.successor),
      admittedServerOperationBinder: bind("patch") as never,
      moduleBroker: {
        importServed: async () => {
          throw new Error("an interpreted-only release imports nothing");
        },
      },
    });
    try {
      log.length = 0;
      const successor = await install(after, facet, {
        ref: store._$ref,
        correspondence: accepted(before, after),
      });
      expect(successor.successor.slots.get(moduleScopeSlot("app/main.tsx"))!.bindsTransport).toBe(
        false,
      );
      const handle = await applyReservedPatch(
        loader,
        patchManifest(imageB, imageA, after.id),
        successor.successor,
      );
      expect(handle.failed).toEqual([]);
      handle.commit();
      expect(handle.landed).toContain(moduleScopeSlot("app/main.tsx"));
      expect(log).toEqual([]);
      host.querySelector<HTMLButtonElement>("#save")!.click();
      host.querySelector<HTMLButtonElement>("#ping")!.click();
      await Promise.resolve();
      expect(log).toEqual(["call:sr-save:cold:[1]", "call:sr-ping:cold:[]"]);
    } finally {
      loader.dispose();
      dispose();
      store.dispose();
      host.remove();
    }
  });

  it("exposes a server export's stub on its module-scope record from the operation row's record name", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: "export default function App() { return <p>application</p>; }",
        },
        { path: "app/server.ts", source: 'export function load() { "use server"; return 1; }' },
      ],
      vehicle,
    );
    const declaration = project.files
      .find((row) => row.path === "app/server.ts")!
      .nf.children.find((row) => row.kind === "FuncDecl")!;
    const pins = { programId: "program:record-name", activationId: "activation:record-name" };
    const serverReferenceId = nativeServerReferenceIdOf({
      callableId: "app/server.ts#load",
      callableVersion: declaration.id,
      transport: "operation",
      ...pins,
    });
    const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
      sessionId: "application",
      walEpoch: "epoch",
      seq: 0,
      projectId,
    });
    const input = clientInputForRevision({
      routing: undefined,
      project,
      projectId,
      authoredSiteRoster: roster,
      admittedServerReferences: {
        pins,
        references: [
          {
            serverReferenceId,
            transport: "operation" as const,
            callableId: "app/server.ts#load",
            declarationId: declaration.id,
            callableVersion: declaration.id,
            modulePath: "app/server.ts",
            exportName: "load",
          },
        ],
        bindings: [{ modulePath: "app/server.ts", exportName: "load", serverReferenceId }],
        occurrences: [
          {
            declarationId: declaration.id,
            ownerId: serverReferenceId,
            occurrence: declaration.id,
            callableId: "app/server.ts#load",
            operationVersion: declaration.id,
          },
        ],
      },
    });
    // The release's table serves the stub's callable key; native data would carry it.
    const prepared = prepareApplicationClient({
      project,
      defaults,
      ssr: false,
      entry: input.entry,
      transport: {
        ...interpretedClientTransportOfLaneInputV1(input),
        nativeServerIdentities: {
          ...releaseTable([]),
          callables: [
            {
              callableKey: nativeCallableKeyOf({
                callableId: "app/server.ts#load",
                transport: "operation",
              }),
              serverReferenceId,
            },
          ],
        },
      },
      installedLibraryIdOf: () => libraryHash,
    });
    expect(prepared!.units.get("app/server.ts")!.unit.operations).toEqual([
      { serverReferenceId, recordName: "load", binding: { serverReferenceId } },
    ]);
    expect(prepared!.units.get("app/main.tsx")!.unit.operations).toEqual([]);
    const log: string[] = [];
    const store = { routerNotFound: nativeRouterNotFoundV1 };
    const { successor } = await install(prepared!, store);
    const { bodies, client } = slotTable();
    defineInterpretedSlots(successor, client, {
      ...noPorts,
      bindServerOperation: binders(log)("cold"),
    });
    const load = scopeOf(bodies, "app/server.ts")[
      moduleScopeBindingName("app/server.ts", "load")
    ] as () => Promise<unknown>;
    expect(log).toEqual([`bind:${serverReferenceId}:cold`]);
    await load();
    expect(log).toEqual([`bind:${serverReferenceId}:cold`, `call:${serverReferenceId}:cold:[]`]);
    interpretedGraphOf(store).handle.dispose();
  });

  it("refuses a successor whose unchanged unit has no installed stubs", async () => {
    const { prepared } = await issued(files(), { transport: transportOf("sr-save") });
    const store = installClientExecution();
    const facet = store._$clientStore!;
    const { successor } = await install(prepared, facet, { ref: store._$ref });
    // A graph that never registered the units' module-scope slots holds no stubs for them.
    expect(() => successor.graph()).toThrow(/has no installed cross-host stubs/);
    store.dispose();
  });
});

/** One saved or candidate record of `source`, as its issuer prepared it. */
async function preparedSource(source: string, seq: number) {
  return (await issued({ "app/main.tsx": source }, { seq })).prepared;
}
/** Install `saved` into a fresh store and render its entry. */
async function renderSaved(saved: PreparedNfRecord, props: unknown = {}) {
  const store = installClientExecution();
  const facet = store._$clientStore!;
  const { successor } = await install(saved, facet, { ref: store._$ref });
  defineInterpretedSlots(successor, store, noPorts);
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = web.render(() => store._$ref("app/main.tsx#App")(props) as Element, host);
  return { store, facet, host, dispose };
}
/** The preview successor's install input: the candidate record, its units by path, and candidate evidence. */
function previewOf(
  saved: PreparedNfRecord,
  next: PreparedNfRecord,
  epoch: string,
  breaks: InterpreterRecordCorrespondenceV1["breaks"] = [],
) {
  return {
    epoch,
    recordId: next.id,
    record: decodeNfRecordV1(next.recordBytes, { verify: "issuer" }, next.recordParts),
    units: new Map(
      [...next.units].map(([path, row]) => [path, decodeNfUnitV1(row.bytes, { verify: "issuer" })]),
    ),
    correspondence: { previous: saved.id, next: next.id, step: "candidate" as const, breaks },
  };
}

describe("application client preview (record successor)", () => {
  it("keeps a client-only preview provisional and cancellation restores the saved graph and state", async () => {
    const saved = await preparedSource(SOURCE, 0);
    const draft = await preparedSource(SOURCE.replace('title="before"', 'title="draft"'), 0);
    const replaced = await preparedSource(
      SOURCE.replace("createSignal(0)", "createSignal(9)").replace(
        'title="before"',
        'title="replacement"',
      ),
      0,
    );
    const Context = solid.createContext("native");
    const { store, facet, host, dispose } = await renderSaved(saved, { context: Context });
    const instance = interpretedGraphOf(facet).handle;
    const epoch = "ephemeral";
    try {
      host.querySelector("button")!.click();
      solid.flush();
      expect(host.textContent).toBe("native:1add");
      previewInterpretedCandidate({ store: facet, ...previewOf(saved, draft, epoch) });
      expect(host.querySelector("p")!.title).toBe("draft");
      expect(host.textContent).toBe("native:1add");
      host.querySelector("button")!.click();
      solid.flush();
      expect(host.textContent).toBe("native:2add");
      previewInterpretedCandidate({ store: facet, ...previewOf(saved, replaced, epoch) });
      expect(host.querySelector("p")!.title).toBe("replacement");
      expect(host.textContent).toBe("native:9add");
      expect(instance.lastUpdate?.resets).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: "KST_CLIENT_STATE_RESET",
            binding: "count,setCount",
            primitive: "createSignal",
            repair: { id: "inspect-state-reset", params: expect.objectContaining({ index: 0 }) },
          }),
        ]),
      );
      revertClientPreview(facet, "other-epoch");
      expect(host.textContent).toBe("native:9add");
      revertClientPreview(facet, epoch);
      expect(host.querySelector("p")!.title).toBe("before");
      expect(host.textContent).toBe("native:2add");
      host.querySelector("button")!.click();
      solid.flush();
      expect(host.textContent).toBe("native:3add");
      // The saved record itself with an explicit break: its state resets in the preview only.
      previewInterpretedCandidate({
        store: facet,
        ...previewOf(saved, saved, epoch, [
          { scope: "component", path: "app/main.tsx", component: "App", name: "count" },
        ]),
      });
      expect(host.textContent).toBe("native:0add");
      revertClientPreview(facet, epoch);
      expect(host.textContent).toBe("native:3add");
      // Evidence that names another running record refuses and leaves the saved graph running.
      expect(() =>
        previewInterpretedCandidate({ store: facet, ...previewOf(draft, draft, epoch) }),
      ).toThrow(/different installed NF records/);
      expect(host.querySelector("p")!.title).toBe("before");
      expect(host.textContent).toBe("native:3add");
    } finally {
      revertClientPreview(facet);
      dispose();
      store.dispose();
      host.remove();
    }
  });

  describe("a preview replacing an open preview", () => {
    /** `App` and its child `Row` each report their body's run through a prop; both hold a signal. */
    const counted = (label: string) =>
      `import { createSignal } from "solid-js";
function Row(props: { ran: (label: string) => void }) { const [n, setN] = createSignal(0); props.ran("row:${label}"); return <li><button class="row" onClick={() => setN(n() + 1)}>{n()}</button></li>; }
export default function App(props: { ran: (label: string) => void }) { const [count, setCount] = createSignal(0); props.ran("${label}"); return <section><p title="${label}">{count()}</p><button class="app" onClick={() => setCount(count() + 1)}>add</button><ul><Row ran={props.ran} /></ul></section>; }`;
    const click = (host: Element, name: string) => {
      host.querySelector<HTMLButtonElement>(`button.${name}`)!.click();
      solid.flush();
    };
    const shown = (host: Element) => [
      host.querySelector("p")!.title,
      host.querySelector("p")!.textContent,
      host.querySelector("button.row")!.textContent,
    ];

    it("runs each body once, under the new candidate, with state mapped from the saved record", async () => {
      const saved = await preparedSource(counted("saved"), 0);
      const one = await preparedSource(counted("one"), 0);
      const two = await preparedSource(counted("two"), 0);
      const ran: string[] = [];
      const { store, facet, host, dispose } = await renderSaved(saved, {
        ran: (label: string) => ran.push(label),
      });
      try {
        click(host, "app");
        click(host, "row");
        expect(ran.splice(0)).toEqual(["saved", "row:saved"]);
        expect(shown(host)).toEqual(["saved", "1", "1"]);
        previewInterpretedCandidate({ store: facet, ...previewOf(saved, one, "e") });
        expect(ran.splice(0)).toEqual(["one", "row:one"]);
        expect(shown(host)).toEqual(["one", "1", "1"]);
        // The second candidate takes the page from the first: no saved body runs in between.
        previewInterpretedCandidate({ store: facet, ...previewOf(saved, two, "e") });
        expect(ran.splice(0)).toEqual(["two", "row:two"]);
        expect(shown(host)).toEqual(["two", "1", "1"]);
        click(host, "app");
        click(host, "row");
        expect(shown(host)).toEqual(["two", "2", "2"]);
        // The saved record itself as the candidate: its bodies run, as a candidate's.
        previewInterpretedCandidate({ store: facet, ...previewOf(saved, saved, "e") });
        expect(ran.splice(0)).toEqual(["saved", "row:saved"]);
        expect(shown(host)).toEqual(["saved", "2", "2"]);
        previewInterpretedCandidate({ store: facet, ...previewOf(saved, one, "e") });
        expect(ran.splice(0)).toEqual(["one", "row:one"]);
        // The preview's end runs the saved bodies once.
        revertClientPreview(facet, "e");
        expect(ran.splice(0)).toEqual(["saved", "row:saved"]);
        expect(shown(host)).toEqual(["saved", "2", "2"]);
        click(host, "app");
        expect(shown(host)).toEqual(["saved", "3", "2"]);
      } finally {
        revertClientPreview(facet);
        dispose();
        store.dispose();
        host.remove();
      }
    });

    it("a candidate refused over an open preview leaves the saved page, its bodies run once", async () => {
      const saved = await preparedSource(counted("saved"), 0);
      const one = await preparedSource(counted("one"), 0);
      // Its `App` throws as it runs: the update fails and reverts.
      const failing = await preparedSource(
        counted("failing").replace(
          'props.ran("failing");',
          'props.ran("failing"); throw new Error("no");',
        ),
        0,
      );
      const ran: string[] = [];
      const { store, facet, host, dispose } = await renderSaved(saved, {
        ran: (label: string) => ran.push(label),
      });
      try {
        click(host, "app");
        ran.length = 0;
        // Refused before anything runs: evidence naming another running record.
        previewInterpretedCandidate({ store: facet, ...previewOf(saved, one, "e") });
        expect(ran.splice(0)).toEqual(["one", "row:one"]);
        expect(() =>
          previewInterpretedCandidate({ store: facet, ...previewOf(one, one, "e") }),
        ).toThrow(/different installed NF records/);
        expect(ran.splice(0)).toEqual(["saved", "row:saved"]);
        expect(shown(host)).toEqual(["saved", "1", "0"]);
        // Refused as it runs: the failed attempt reverts to the saved record itself.
        previewInterpretedCandidate({ store: facet, ...previewOf(saved, one, "e") });
        expect(ran.splice(0)).toEqual(["one", "row:one"]);
        expect(() =>
          previewInterpretedCandidate({ store: facet, ...previewOf(saved, failing, "e") }),
        ).toThrow();
        expect(ran.splice(0)).toEqual(["failing", "saved", "row:saved"]);
        expect(shown(host)).toEqual(["saved", "1", "0"]);
        // No preview is open: a later candidate installs over the saved record.
        previewInterpretedCandidate({ store: facet, ...previewOf(saved, one, "e") });
        expect(ran.splice(0)).toEqual(["one", "row:one"]);
        expect(shown(host)).toEqual(["one", "1", "0"]);
      } finally {
        revertClientPreview(facet);
        dispose();
        store.dispose();
        host.remove();
      }
    });

    it("a candidate that cannot run in place over an open preview is refused with the saved page showing", async () => {
      // A class is never replaced in place (KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE `class-changed`).
      const classed = (label: string, mark: string) =>
        counted(label)
          .replace(
            "export default function App",
            `class Badge { view() { return <em>${mark}</em>; } }\nexport default function App`,
          )
          .replace("<section>", "<section>{new Badge().view()}");
      const saved = await preparedSource(classed("saved", "!"), 0);
      const one = await preparedSource(classed("one", "!"), 0);
      const reclassed = await preparedSource(classed("two", "?"), 0);
      const ran: string[] = [];
      const { store, facet, host, dispose } = await renderSaved(saved, {
        ran: (label: string) => ran.push(label),
      });
      try {
        click(host, "app");
        ran.length = 0;
        expect(previewInterpretedCandidate({ store: facet, ...previewOf(saved, one, "e") })).toBe(
          true,
        );
        expect(ran.splice(0)).toEqual(["one", "row:one"]);
        expect(
          previewInterpretedCandidate({ store: facet, ...previewOf(saved, reclassed, "e") }),
        ).toBe(false);
        expect(ran.splice(0)).toEqual(["saved", "row:saved"]);
        expect(shown(host)).toEqual(["saved", "1", "0"]);
        expect(host.querySelector("em")!.textContent).toBe("!");
        expect(previewInterpretedCandidate({ store: facet, ...previewOf(saved, one, "e") })).toBe(
          true,
        );
        expect(ran.splice(0)).toEqual(["one", "row:one"]);
      } finally {
        revertClientPreview(facet);
        dispose();
        store.dispose();
        host.remove();
      }
    });
  });

  describe("added entry slots", () => {
    const MAIN = "export default function App() { return <main>home</main>; }";
    const page = (name: string) =>
      `export default function ${name}() { return <h1>${name.toLowerCase()} page</h1>; }`;
    const ABOUT = "app/about.tsx#About" as SlotId;
    const CONTACT = "app/contact.tsx#Contact" as SlotId;
    /** The saved record (`app/main.tsx` only) and records adding the named pages. */
    async function records() {
      const saved = (await issued({ "app/main.tsx": MAIN }, { seq: 0 })).prepared;
      const about = (
        await issued({ "app/main.tsx": MAIN, "app/about.tsx": page("About") }, { seq: 0 })
      ).prepared;
      const both = (
        await issued(
          {
            "app/main.tsx": MAIN,
            "app/about.tsx": page("About"),
            "app/contact.tsx": page("Contact"),
          },
          { seq: 0 },
        )
      ).prepared;
      return { saved, about, both };
    }
    /** The saved record installed and its `App` rendered, so an instance runs. */
    async function opened(saved: PreparedNfRecord) {
      const { store, facet, dispose, host } = await renderSaved(saved);
      const close = () => {
        dispose();
        host.remove();
        store.dispose();
      };
      return { store, facet, registry: registryForStore(store), close };
    }
    /** Render `slot` through the store's registry, as a Router's route level reads it. */
    function rendered(store: ReturnType<typeof installClientExecution>, slot: SlotId) {
      const host = document.createElement("div");
      document.body.append(host);
      const dispose = web.render(() => store._$ref(slot)({}) as Element, host);
      return { host, dispose: () => (dispose(), host.remove()) };
    }

    it("a preview dropping an entry mounted outside a Router's route level has no preview", async () => {
      // Only a Router's page goes with the table that named it; nothing unmounts this view.
      const { about } = await records();
      const renamed = (
        await issued({ "app/main.tsx": MAIN, "app/about.tsx": page("Info") }, { seq: 0 })
      ).prepared;
      const { store, facet, close } = await opened(about);
      let view: ReturnType<typeof rendered> | undefined = rendered(store, ABOUT);
      try {
        expect(
          previewInterpretedCandidate({ store: facet, ...previewOf(about, renamed, "e1") }),
        ).toBe(false);
        expect(view.host.textContent).toBe("about page");
        // The mounted view is what refused: with it gone, the same candidate paints.
        view.dispose();
        view = undefined;
        expect(
          previewInterpretedCandidate({ store: facet, ...previewOf(about, renamed, "e1") }),
        ).toBe(true);
      } finally {
        view?.dispose();
        revertClientPreview(facet);
        close();
      }
    });

    it("a preview defines the candidate's added entry slot and a revert withdraws it", async () => {
      const { saved, about } = await records();
      const { store, facet, registry, close } = await opened(saved);
      try {
        expect(registry.has(ABOUT)).toBe(false);
        expect(
          previewInterpretedCandidate({ store: facet, ...previewOf(saved, about, "e1") }),
        ).toBe(true);
        expect(registry.has(ABOUT)).toBe(true);
        const view = rendered(store, ABOUT);
        expect(view.host.textContent).toBe("about page");
        view.dispose();
        // The saved record's own slots keep their registration.
        expect(registry.has("app/main.tsx#App" as SlotId)).toBe(true);
        revertClientPreview(facet, "e1");
        expect(registry.has(ABOUT)).toBe(false);
        expect(registry.get(ABOUT)?.removed).toBe(true);
        expect(registry.has("app/main.tsx#App" as SlotId)).toBe(true);
      } finally {
        revertClientPreview(facet);
        close();
      }
    });

    it("a second preview withdraws the first's slots before defining its own", async () => {
      const { saved, about, both } = await records();
      const { store, facet, registry, close } = await opened(saved);
      try {
        previewInterpretedCandidate({ store: facet, ...previewOf(saved, both, "e1") });
        expect([registry.has(ABOUT), registry.has(CONTACT)]).toEqual([true, true]);
        // A page present in both is withdrawn and defined again; one only the first had is gone.
        previewInterpretedCandidate({ store: facet, ...previewOf(saved, about, "e1") });
        expect([registry.has(ABOUT), registry.has(CONTACT)]).toEqual([true, false]);
        const view = rendered(store, ABOUT);
        expect(view.host.textContent).toBe("about page");
        view.dispose();
        revertClientPreview(facet, "e1");
        expect([registry.has(ABOUT), registry.has(CONTACT)]).toEqual([false, false]);
      } finally {
        revertClientPreview(facet);
        close();
      }
    });

    it("a preview replacing one that defined the same added page runs no saved body and keeps the page's view", async () => {
      // As a streamed write of a file page renaming its component: each prefix's candidate adds
      // the same entry slot, which a Router at that URL shows. A saved body run between two such
      // previews would call the saved server functions the applied server preview no longer has.
      const app = (label: string) =>
        `export default function App(props: { ran: (label: string) => void }) { props.ran("${label}"); return <main>${label}</main>; }`;
      const about = (label: string) =>
        `export default function About() { return <h1>about ${label}</h1>; }`;
      const saved = (await issued({ "app/main.tsx": app("saved") }, { seq: 0 })).prepared;
      const candidate = async (label: string) =>
        (await issued({ "app/main.tsx": app(label), "app/about.tsx": about(label) }, { seq: 0 }))
          .prepared;
      const one = await candidate("one");
      const two = await candidate("two");
      const ran: string[] = [];
      const { store, facet, host, dispose } = await renderSaved(saved, {
        ran: (label: string) => ran.push(label),
      });
      const registry = registryForStore(store);
      let view: ReturnType<typeof rendered> | undefined;
      try {
        expect(ran.splice(0)).toEqual(["saved"]);
        previewInterpretedCandidate({ store: facet, ...previewOf(saved, one, "e1") });
        expect(ran.splice(0)).toEqual(["one"]);
        view = rendered(store, ABOUT);
        expect(view.host.textContent).toBe("about one");
        previewInterpretedCandidate({ store: facet, ...previewOf(saved, two, "e1") });
        solid.flush();
        expect(ran.splice(0)).toEqual(["two"]);
        expect(host.textContent).toBe("two");
        expect(registry.has(ABOUT)).toBe(true);
        expect(view.host.textContent).toBe("about two");
        view.dispose();
        view = undefined;
        revertClientPreview(facet, "e1");
        expect(ran.splice(0)).toEqual(["saved"]);
        expect([registry.has(ABOUT), registry.get(ABOUT)?.removed]).toEqual([false, true]);
      } finally {
        view?.dispose();
        revertClientPreview(facet);
        dispose();
        host.remove();
        store.dispose();
      }
    });

    it("a preview refused after the open one handed it its added page re-runs the saved record and withdraws the page", async () => {
      // A class is never replaced in place (KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE `class-changed`).
      const app = (label: string, mark: string) =>
        `class Badge { view() { return <em>${mark}</em>; } }\nexport default function App(props: { ran: (label: string) => void }) { props.ran("${label}"); return <main>{new Badge().view()}${label}</main>; }`;
      const saved = (await issued({ "app/main.tsx": app("saved", "!") }, { seq: 0 })).prepared;
      const candidate = async (label: string, mark: string) =>
        (
          await issued(
            { "app/main.tsx": app(label, mark), "app/about.tsx": page("About") },
            { seq: 0 },
          )
        ).prepared;
      const one = await candidate("one", "!");
      const reclassed = await candidate("two", "?");
      const ran: string[] = [];
      const { store, facet, host, dispose } = await renderSaved(saved, {
        ran: (label: string) => ran.push(label),
      });
      const registry = registryForStore(store);
      try {
        expect(previewInterpretedCandidate({ store: facet, ...previewOf(saved, one, "e1") })).toBe(
          true,
        );
        expect(ran.splice(0)).toEqual(["saved", "one"]);
        expect([registry.has(ABOUT), host.textContent]).toEqual([true, "!one"]);
        // Handed the page, then refused before it runs: the saved record re-runs and no
        // preview owns the page, so it is withdrawn.
        expect(
          previewInterpretedCandidate({ store: facet, ...previewOf(saved, reclassed, "e1") }),
        ).toBe(false);
        expect(ran.splice(0)).toEqual(["saved"]);
        expect(host.textContent).toBe("!saved");
        expect([registry.has(ABOUT), registry.get(ABOUT)?.removed]).toEqual([false, true]);
      } finally {
        revertClientPreview(facet);
        dispose();
        host.remove();
        store.dispose();
      }
    });

    it("a release after a preview adds the slots it has too, which the preview's end leaves, and withdraws the rest", async () => {
      const { saved, about, both } = await records();
      const { store, facet, registry, close } = await opened(saved);
      try {
        previewInterpretedCandidate({ store: facet, ...previewOf(saved, both, "e1") });
        // The release's loader classifies a preview's own slot as an add.
        expect([registry.has(ABOUT), registry.released(ABOUT)]).toEqual([true, false]);
        const { successor } = await install(about, facet, {
          ref: store._$ref,
          correspondence: { previous: saved.id, next: about.id, step: "candidate", breaks: [] },
        });
        // As the loader lands the release's added slot and reserves it before its graph moves.
        const bodies = new Map(
          [...successor.slots].map(([slot, registration]) => [
            slot,
            registration.register(noPorts),
          ]),
        );
        const tx = beginPatch(
          { write: [], add: [ABOUT], remove: [] },
          { store, report: () => undefined, mode: "prepare" },
        );
        tx.land(ABOUT, bodies.get(ABOUT));
        await tx.settled;
        tx.reserveAdded();
        expect(registry.released(ABOUT)).toBe(true);
        const transaction = successor.graph();
        transaction.apply();
        // The release owns the slot it has; the other is withdrawn.
        expect([registry.has(ABOUT), registry.has(CONTACT)]).toEqual([true, false]);
        tx.commit();
        transaction.commit();
        expect(runningInterpretedRecord(facet)).toBe(about.id);
        expect(interpretedGraphOf(facet).slots.has(ABOUT)).toBe(true);
        const view = rendered(store, ABOUT);
        expect(view.host.textContent).toBe("about page");
        view.dispose();
      } finally {
        close();
      }
    });

    it("a release that fails after reserving a preview's slot leaves it undefined, and a later preview adds it again", async () => {
      const { saved, about } = await records();
      const { store, facet, registry, close } = await opened(saved);
      try {
        previewInterpretedCandidate({ store: facet, ...previewOf(saved, about, "e1") });
        // The release adds the slot: preflight admits it, and it reserves it before its graph moves.
        const tx = beginPatch(
          { write: [], add: [ABOUT], remove: [] },
          { store, report: () => undefined, mode: "prepare" },
        );
        tx.settled.catch(() => undefined);
        tx.reserveAdded();
        // The preview ending before the release commits leaves the reservation alone.
        revertClientPreview(facet, "e1");
        expect([registry.has(ABOUT), registry.get(ABOUT)?.removed]).toEqual([true, false]);
        // The release fails: the slot was not last-good, so it is removed, not the preview's body.
        tx.abort();
        expect([registry.has(ABOUT), registry.get(ABOUT)?.removed]).toEqual([false, true]);
        expect(
          previewInterpretedCandidate({ store: facet, ...previewOf(saved, about, "e1") }),
        ).toBe(true);
        const view = rendered(store, ABOUT);
        expect(view.host.textContent).toBe("about page");
        view.dispose();
        revertClientPreview(facet, "e1");
        expect(registry.has(ABOUT)).toBe(false);
      } finally {
        revertClientPreview(facet);
        close();
      }
    });
  });

  it("carries unchanged signals across grown, shrunk and renamed destructuring and resets a renamed signal binder", async () => {
    const source =
      'import { createSignal } from "solid-js"; const pair = [1, 2, 3]; const [first, second] = pair; export default function App() { const [count, setCount] = createSignal(0); const [left, right] = pair; return <section><p>{first + left}:{count()}</p><button onClick={() => setCount(count() + 1)}>add</button></section>; }';
    const saved = await preparedSource(source, 0);
    const { store, facet, host, dispose } = await renderSaved(saved);
    const epoch = "ephemeral";
    try {
      host.querySelector("button")!.click();
      solid.flush();
      expect(host.textContent).toBe("2:1add");
      for (const [from, to] of [
        ["const [first, second] = pair", "const [first, second, third] = pair"],
        ["const [left, right] = pair", "const [left] = pair"],
        ["const [first, second] = pair", "const [first, other] = pair"],
        ["const [left, right] = pair", "const [left, right, extra] = pair"],
        ["const [first, second] = pair", "const [first] = pair"],
        ["const [left, right] = pair", "const [left, other] = pair"],
      ] as const) {
        const edited = await preparedSource(source.replace(from, to), 0);
        previewInterpretedCandidate({ store: facet, ...previewOf(saved, edited, epoch) });
        expect(host.textContent).toBe("2:1add");
        revertClientPreview(facet, epoch);
        expect(host.textContent).toBe("2:1add");
      }
      const renamed = await preparedSource(
        source
          .replace("[count, setCount]", "[count, bump]")
          .replace("setCount(count() + 1)", "bump(count() + 1)"),
        0,
      );
      previewInterpretedCandidate({ store: facet, ...previewOf(saved, renamed, epoch) });
      expect(host.textContent).toBe("2:0add");
      revertClientPreview(facet, epoch);
      expect(host.textContent).toBe("2:1add");
    } finally {
      revertClientPreview(facet);
      dispose();
      store.dispose();
      host.remove();
    }
  });
});

/**
 * Local preview state (plan §9.8): the page's literal candidate (`localLiteralCandidateV1` over the
 * running unit, under a local record) installs with self-issued evidence that pairs every
 * non-declaration site with itself; the release of the same edit, saved through the NF operation
 * executor, installs with the host's accepted evidence and its operation pairs. Each signal has the
 * same fate on both.
 */
describe("local literal candidate state", () => {
  const PATH = "app/main.tsx";
  const LOCAL = `import { createSignal } from "solid-js";
function Counter(props: { label: string }) {
  const [c, setC] = createSignal(0);
  return <button id="child" onClick={() => setC(c() + 1)}>{props.label}{c()}</button>;
}
export default function App() {
  const [n, setN] = createSignal(0);
  return (
    <section>
      <h1 id="title" title="t">Hello</h1>
      <button id="outer" onClick={() => setN(n() + 1)}>n{n()}</button>
      <div id="box" title="box">
        <Counter id="counter" label="c" />
      </div>
    </section>
  );
}
`;
  /** A signal created in a \`For\` callback inside the edited element: its state has no source origin. */
  const LISTED = LOCAL.replace(
    'import { createSignal } from "solid-js";',
    'import { createSignal, For } from "solid-js";',
  ).replace(
    '        <Counter id="counter" label="c" />\n',
    `        <For each={["x"]}>
          {(item) => {
            const [m, setM] = createSignal(0);
            return <button id="inner" onClick={() => setM(m() + 1)}>m{m()}</button>;
          }}
        </For>
        <Counter id="counter" label="c" />
`,
  );
  type Edit =
    | { readonly id: string; readonly kind: "text"; readonly text: string }
    | {
        readonly id: string;
        readonly kind: "attribute";
        readonly name: string;
        readonly text: string;
      };
  /** The path of the element whose `id` attribute is `id`. */
  const elementPath = (root: NormNode, id: string): readonly number[] => {
    const found: number[][] = [];
    const visit = (node: NormNode, path: number[]): void => {
      if (
        JsxElement.is(node) &&
        JsxElement.attrs(node).some(
          (row) => Attr.is(row) && Attr.name(row) === "id" && row.children[0]?.atoms[0] === id,
        )
      )
        found.push(path);
      node.children.forEach((child, at) => visit(child, [...path, at]));
    };
    visit(root, []);
    expect(found, id).toHaveLength(1);
    return found[0]!;
  };
  /** The slot of `edit` in the running unit, as the host's element facts name it. */
  const slotOf = (moduleId: string, unitId: string, root: NormNode, edit: Edit) => {
    const at = elementPath(root, edit.id);
    const element = nodeAtPath(root, at)! as NormNode & { kind: "Element" };
    if (edit.kind === "text")
      return {
        target: { kind: "text" as const },
        kind: "text" as const,
        moduleId,
        unitId,
        path: [...at, JsxElement.contentChildSlot(element, 0)],
      };
    const index = JsxElement.attrs(element).findIndex(
      (row) => Attr.is(row) && Attr.name(row) === edit.name,
    );
    return {
      target: { kind: "attribute" as const, name: edit.name },
      kind: "string" as const,
      moduleId,
      unitId,
      path: [...at, ...JsxElement.attrPath(element, index), Attr.slots.value],
    };
  };
  /**
   * The local candidate install of `edit` over the running instance, as the editing page's port
   * calls it: the slot the element facts name (the served unit's ids), and the value the save writes.
   */
  const candidateOf = (saved: PreparedNfRecord, edit: Edit, epoch = "local") => {
    const running = delivered(saved);
    const ref = running.record.units.find((row) => row.path === PATH)!;
    const unit = running.units.get(ref.unitId)!;
    return {
      epoch,
      modulePath: PATH,
      slot: slotOf(unit.unit.moduleId, ref.unitId, unit.node, edit),
      value:
        edit.kind === "text"
          ? ({ kind: "text", text: edit.text } as const)
          : ({ kind: "string", text: edit.text } as const),
    };
  };
  /** The saved release of `edit`: the executor's bytes, with its kept nodes' pairs as the host issues them. */
  const savedRelease = async (before: Awaited<ReturnType<typeof issued>>, edit: Edit) => {
    const file = before.project.files.find((row) => row.path === PATH)!;
    const target = {
      kind: "node" as const,
      path: PATH,
      id: nodeAtPath(file.nf, elementPath(file.nf, edit.id))!.id,
    };
    const outcome = applyNfOperationsV1({
      catalogRecords: NO_CATALOG_RECORDS_V1,
      files: [file],
      operations: [
        edit.kind === "text"
          ? { kind: "jsx.content.set", target, content: { kind: "text", text: edit.text } }
          : {
              kind: "jsx.property.set",
              target,
              name: edit.name,
              valueExpression: JSON.stringify(edit.text),
            },
      ],
      reprint: false,
    });
    if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome.diagnostic));
    const changed = outcome.changed.find((row) => row.path === PATH)!;
    const after = await issued({ [PATH]: changed.text }, { seq: 1 });
    const sitePairs = authoredSiteOperationPairsV1({
      previousRoster: before.roster,
      nextRoster: after.roster,
      modules: [{ path: PATH, kept: changed.kept! }],
    });
    expect(sitePairs.length).toBeGreaterThan(0);
    const evidence: InterpreterRecordCorrespondenceV1 = {
      ...accepted(before.prepared, after.prepared),
      sitePairs,
    };
    return { prepared: after.prepared, evidence };
  };
  const SIGNALS = ["outer", "inner", "child"];
  /**
   * What the page shows of the edit (an element's text or `title`; the component use's label, in
   * the button it renders), each signal, and the update's resets.
   */
  const observe = (
    host: HTMLElement,
    edit: Edit,
    resets: readonly ClientInterpreterStateReset[],
  ) => ({
    edited:
      edit.id === "counter"
        ? host.querySelector("#child")!.textContent
        : edit.kind === "text"
          ? host.querySelector(`#${edit.id}`)!.textContent
          : host.querySelector(`#${edit.id}`)!.getAttribute("title"),
    signals: SIGNALS.flatMap((id) => {
      const node = host.querySelector(`#${id}`);
      return node === null ? [] : [node.textContent];
    }),
    resets: resets.map((row) => `${row.code} ${row.declaration} ${row.binding}`),
  });
  /** A refused install: its code. */
  const refusal = (error: unknown) => ({ refused: (error as { code?: string }).code });

  /** Render `source` and change each signal; `close` disposes the page. */
  async function rendered(source = LOCAL) {
    const before = await issued({ [PATH]: source }, { seq: 0 });
    const store = installClientExecution();
    const facet = store._$clientStore!;
    const cold = await install(before.prepared, facet, { ref: store._$ref });
    defineInterpretedSlots(cold.successor, store, noPorts);
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(() => store._$ref(`${PATH}#App` as SlotId)({}) as Element, host);
    const loader = createPatchLoader({
      initialImageId: imageA,
      libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== libraryHash,
      report: () => {},
      initialSlotHashes: slotKeysOf(cold.successor),
      moduleBroker: { importServed: async () => ({ default() {} }) },
    });
    SIGNALS.forEach((id, at) => {
      for (let click = 0; click <= at; click += 1) {
        host.querySelector<HTMLButtonElement>(`#${id}`)?.click();
        solid.flush();
      }
    });
    return {
      before,
      store,
      facet,
      host,
      loader,
      /** Stage `release` (the install's KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE probe) and return its successor. */
      stage: async (release: Awaited<ReturnType<typeof savedRelease>>) => {
        const installed = await install(release.prepared, facet, {
          ref: store._$ref,
          correspondence: release.evidence,
        });
        expect(installed.successor.replacesInstance).toBe(false);
        return installed.successor;
      },
      /** Apply and commit a staged release's patch. */
      reveal: async (
        release: Awaited<ReturnType<typeof savedRelease>>,
        successor: InterpretedSlotSuccessor,
      ) => {
        const patch = await applyReservedPatch(
          loader,
          patchManifest(imageB, imageA, release.prepared.id),
          successor,
        );
        expect(patch.failed).toEqual([]);
        patch.commit();
        solid.flush();
      },
      close: () => {
        endLocalCandidateV1(facet);
        revertClientPreview(facet);
        loader.dispose();
        dispose();
        store.dispose();
        host.remove();
      },
    };
  }

  /** Render `source`, change each signal, then install the candidate of `edit` and its saved release. */
  async function journey(edit: Edit, source = LOCAL) {
    const page = await rendered(source);
    const { before, facet, host } = page;
    const lastResets = () => interpretedGraphOf(facet).handle.lastUpdate?.resets ?? [];
    try {
      const changed = observe(host, edit, []).signals;
      let preview;
      let moduleId: string | undefined;
      try {
        const installed = previewLocalCandidateV1(facet, candidateOf(before.prepared, edit));
        if (installed.kind !== "installed") throw new Error(JSON.stringify(installed));
        moduleId = installed.moduleId;
        preview = observe(host, edit, lastResets());
      } catch (error) {
        preview = refusal(error);
      }
      const release = await savedRelease(before, edit);
      let saved;
      try {
        await page.reveal(release, await page.stage(release));
        saved = observe(host, edit, lastResets());
        // Reconciliation's read: the release's unit is the candidate but for its spans.
        const unit = runningUnitV1(facet, PATH)!;
        expect(unit.unitId).toBe(release.prepared.units.get(PATH)!.id);
        if (moduleId !== undefined) expect(unit.moduleId).toBe(moduleId);
      } catch (error) {
        saved = refusal(error);
      }
      return { changed, preview, saved };
    } finally {
      page.close();
    }
  }

  it.each([
    {
      label: "an h1 text edit",
      edit: { id: "title", kind: "text", text: "Quarterly results" },
      edited: "Quarterly results",
    },
    {
      label: "an h1 attribute edit",
      edit: { id: "title", kind: "attribute", name: "title", text: "A longer title" },
      edited: "A longer title",
    },
    // The plan expected the state below an edited element to reset; it is kept, on both sides: a
    // site pair preserves an element whose tag is unchanged, whatever its attributes.
    {
      label: "an attribute edit of the element holding a component use",
      edit: { id: "box", kind: "attribute", name: "title", text: "crate" },
      edited: "crate",
    },
    {
      label: "a literal prop edit of the component use itself",
      edit: { id: "counter", kind: "attribute", name: "label", text: "count " },
      edited: "count 3",
    },
  ] as const)(
    "keeps every signal across the candidate and the saved release of $label",
    async ({ edit, edited }) => {
      const { changed, preview, saved } = await journey(edit);
      expect(changed).toEqual(["n1", "c3"]);
      expect(preview).toEqual(saved);
      // The counter button shows its label before its count.
      const signals = edit.id === "counter" ? ["n1", edited] : changed;
      expect(saved).toEqual({ edited, signals, resets: [] });
    },
  );

  it("skips the preview and installs the saved release with only unpaired signals reset", async () => {
    const { preview, saved } = await journey(
      { id: "box", kind: "attribute", name: "title", text: "crate" },
      LISTED,
    );
    expect(preview).toEqual({ refused: "KST_INTERPRETED_CLIENT_UPDATE_REFUSED" });
    expect(saved).toEqual({
      edited: "crate",
      signals: ["n0", "m0", "c3"],
      resets: [
        "KST_CLIENT_STATE_RESET app/main.tsx#App n,setN",
        "KST_CLIENT_STATE_RESET app/main.tsx#App m,setM",
      ],
    });
  });

  it("reports state lost restoring the running page when a release aborts after apply", async () => {
    const page = await rendered(LISTED);
    const edit = { id: "box", kind: "attribute", name: "title", text: "crate" } as const;
    try {
      const release = await savedRelease(page.before, edit);
      const graph = (await page.stage(release)).graph();
      const handle = interpretedGraphOf(page.facet).handle;
      const previous = handle.lastUpdate;
      graph.apply();
      graph.abort();
      solid.flush();
      expect(handle.lastUpdate).toBe(previous);
      expect(observe(page.host, edit, [])).toEqual({
        edited: "box",
        signals: ["n0", "m0", "c3"],
        resets: [],
      });
      await page.reveal(release, await page.stage(release));
      const resets = observe(page.host, edit, handle.lastUpdate?.resets ?? []).resets;
      // Both the rollback and the next successful apply reset the two unmatched signals.
      expect(resets.filter((row) => row.endsWith(" n,setN"))).toHaveLength(2);
      expect(resets.filter((row) => row.endsWith(" m,setM"))).toHaveLength(2);
    } finally {
      page.close();
    }
  });

  const TITLE = { id: "title", kind: "text", text: "Quarterly results" } as const;
  const titleOf = (host: HTMLElement) => host.querySelector("#title")!.textContent;
  const signalsOf = (host: HTMLElement) => observe(host, TITLE, []).signals;

  it("builds from the running unit, replaces the open candidate, refuses a stale unit or value and never commits", async () => {
    const page = await rendered();
    const { before, facet, host } = page;
    const heard: string[] = [];
    const listen = (name: string) => (reason: string) => heard.push(`${name}:${reason}`);
    const saved = runningUnitV1(facet, PATH)!;
    try {
      const first = previewLocalCandidateV1(facet, {
        ...candidateOf(before.prepared, { ...TITLE, text: "Quarterly" }, "first"),
        onAbort: listen("first"),
      });
      expect(first).toEqual({ kind: "installed", moduleId: expect.stringMatching(/^b3:/) });
      expect(first.kind === "installed" && first.moduleId).not.toBe(saved.moduleId);
      expect(titleOf(host)).toBe("Quarterly");
      // The candidate's output is pending in page observation: the port's `nodes()` reads the
      // edited element's site there, and every other query reads it provisional.
      const observation = installedPageObservation()!;
      const title = host.querySelector("#title")!;
      const running = delivered(before.prepared);
      const ref = running.record.units.find((row) => row.path === PATH)!;
      const sites = running.units
        .get(ref.unitId)!
        .unit.sites.filter((site) => observation.pendingNodes(site.ref).includes(title));
      expect(sites).toHaveLength(1);
      expect(observation.pendingNodes(sites[0]!.ref)).toEqual([title]);
      expect(observation.resolve(title)).toEqual({ kind: "unavailable", reason: "provisional" });
      const second = previewLocalCandidateV1(facet, {
        ...candidateOf(before.prepared, TITLE, "second"),
        onAbort: listen("second"),
      });
      expect(second.kind).toBe("installed");
      await Promise.resolve(); // abort listeners run from a microtask
      expect(heard).toEqual(["first:replaced"]);
      expect(titleOf(host)).toBe("Quarterly results");
      expect(signalsOf(host)).toEqual(["n1", "c3"]);
      // The candidate never commits: the store runs the saved record and unit.
      expect(runningInterpretedRecord(facet)).toBe(before.prepared.id);
      expect(runningUnitV1(facet, PATH)).toEqual(saved);

      // A slot of another unit refuses and ends the open candidate: the saved page shows.
      const stale = candidateOf(before.prepared, TITLE, "stale");
      expect(
        previewLocalCandidateV1(facet, {
          ...stale,
          slot: { ...stale.slot, unitId: `b3:${"0".repeat(64)}` },
        }),
      ).toEqual({ kind: "refused", reason: "stale-unit", detail: expect.any(String) });
      await Promise.resolve(); // abort listeners run from a microtask
      expect(heard).toEqual(["first:replaced", "second:replaced"]);
      expect(titleOf(host)).toBe("Hello");

      // A value the builder refuses (no value) shows the saved page too.
      previewLocalCandidateV1(facet, {
        ...candidateOf(before.prepared, TITLE, "third"),
        onAbort: listen("third"),
      });
      expect(titleOf(host)).toBe("Quarterly results");
      expect(
        previewLocalCandidateV1(facet, candidateOf(before.prepared, { ...TITLE, text: "" })),
      ).toEqual({ kind: "refused", reason: "builder", detail: "text is empty" });
      await Promise.resolve(); // abort listeners run from a microtask
      expect(heard.at(-1)).toBe("third:replaced");
      expect(titleOf(host)).toBe("Hello");

      // An explicit end.
      previewLocalCandidateV1(facet, {
        ...candidateOf(before.prepared, TITLE, "fourth"),
        onAbort: listen("fourth"),
      });
      endLocalCandidateV1(facet);
      await Promise.resolve(); // abort listeners run from a microtask
      expect(heard.at(-1)).toBe("fourth:ended");
      expect(titleOf(host)).toBe("Hello");
      expect(signalsOf(host)).toEqual(["n1", "c3"]);
    } finally {
      page.close();
    }
  });

  it("keeps a local candidate through the agent's revert, refuses one under an agent preview, and ends one for an arriving agent preview", async () => {
    const page = await rendered();
    const { before, facet, host } = page;
    const heard: string[] = [];
    const agent = await preparedSource(LOCAL.replace(">Hello<", ">Agent<"), 0);
    try {
      previewLocalCandidateV1(facet, {
        ...candidateOf(before.prepared, TITLE),
        onAbort: (reason) => heard.push(reason),
      });
      // The agent controller's refresh (feed open or reconnect) reverts only agent previews.
      revertClientPreview(facet);
      expect(titleOf(host)).toBe("Quarterly results");
      expect(heard).toEqual([]);

      expect(
        previewInterpretedCandidate({
          store: facet,
          ...previewOf(before.prepared, agent, "agent"),
        }),
      ).toBe(true);
      await Promise.resolve(); // abort listeners run from a microtask
      expect(heard).toEqual(["agent-preview"]);
      expect(titleOf(host)).toBe("Agent");
      expect(previewLocalCandidateV1(facet, candidateOf(before.prepared, TITLE))).toEqual({
        kind: "refused",
        reason: "agent-preview",
        detail: expect.any(String),
      });
      expect(titleOf(host)).toBe("Agent");
      // Ending a local candidate leaves the agent preview.
      endLocalCandidateV1(facet);
      expect(titleOf(host)).toBe("Agent");
      revertClientPreview(facet);
      expect(titleOf(host)).toBe("Hello");
      expect(signalsOf(host)).toEqual(["n1", "c3"]);
    } finally {
      page.close();
    }
  });

  it("leaves the saved interpreter instance running after a thrown or KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE install", async () => {
    // A literal inside a class: the class is never replaced in place (KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE class-changed).
    const CLASSED = LOCAL.replace(
      "export default function App() {",
      'class Badge { view() { return <em id="badge" title="b">!</em>; } }\nexport default function App() {',
    ).replace("<h1 ", "{new Badge().view()}<h1 ");
    const page = await rendered(CLASSED);
    const { before, facet, host } = page;
    const heard: string[] = [];
    try {
      previewLocalCandidateV1(facet, {
        ...candidateOf(before.prepared, TITLE),
        onAbort: (reason) => heard.push(reason),
      });
      expect(titleOf(host)).toBe("Quarterly results");
      const unsupported = previewLocalCandidateV1(
        facet,
        candidateOf(before.prepared, { id: "badge", kind: "attribute", name: "title", text: "c" }),
      );
      expect(unsupported).toEqual({
        kind: "unsupported",
        diagnostic: expect.objectContaining({
          code: "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE",
          reason: "class-changed",
        }),
      });
      await Promise.resolve(); // abort listeners run from a microtask
      expect(heard).toEqual(["replaced"]);
      expect(titleOf(host)).toBe("Hello");
      expect(host.querySelector("#badge")!.getAttribute("title")).toBe("b");
      expect(signalsOf(host)).toEqual(["n1", "c3"]);
    } finally {
      page.close();
    }
    // A thrown update (KST_INTERPRETED_CLIENT_UPDATE_REFUSED state-origin-ambiguous) ends the open candidate and keeps the
    // saved page and its state.
    const listed = await rendered(LISTED);
    try {
      const box = { id: "box", kind: "attribute", name: "title", text: "crate" } as const;
      expect(() =>
        previewLocalCandidateV1(listed.facet, candidateOf(listed.before.prepared, box)),
      ).toThrow(expect.objectContaining({ code: "KST_INTERPRETED_CLIENT_UPDATE_REFUSED" }));
      expect(observe(listed.host, box, [])).toEqual({
        edited: "box",
        signals: ["n1", "m2", "c3"],
        resets: [],
      });
    } finally {
      listed.close();
    }
  });

  it("keeps a candidate open at staging painted until the release applies", async () => {
    const page = await rendered();
    const { before, facet, host } = page;
    const heard: string[] = [];
    try {
      previewLocalCandidateV1(facet, {
        ...candidateOf(before.prepared, { ...TITLE, text: "Quarterly" }, "first"),
        onAbort: (reason) => heard.push(`first:${reason}`),
      });
      const release = await savedRelease(before, TITLE);
      // Staging probes KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE against the saved record with the candidate still painted.
      const successor = await page.stage(release);
      expect(heard).toEqual([]);
      expect(titleOf(host)).toBe("Quarterly");
      // A newer candidate while the release's patch waits replaces it; the open one stays painted
      // until the release applies, in the same task as the release's update.
      const second = previewLocalCandidateV1(facet, {
        ...candidateOf(before.prepared, TITLE, "second"),
        onAbort: (reason) => heard.push(`second:${reason}`),
      });
      expect(second.kind).toBe("installed");
      const shown = new Set<string | null>();
      let revealed = false;
      const reveal = page.reveal(release, successor).finally(() => {
        revealed = true;
      });
      while (!revealed) {
        shown.add(titleOf(host));
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      await reveal;
      shown.add(titleOf(host));
      expect(shown).toEqual(new Set(["Quarterly results"]));
      await Promise.resolve(); // abort listeners run from a microtask
      expect(heard).toEqual(["first:replaced", "second:release"]);
      expect(signalsOf(host)).toEqual(["n1", "c3"]);
      expect(runningUnitV1(facet, PATH)!.moduleId).toBe(
        second.kind === "installed" ? second.moduleId : undefined,
      );
    } finally {
      page.close();
    }
  });
});

describe("interpreted slot successor in the client patch transaction", () => {
  const ESM = "app/esm.tsx#Esm",
    A = "app/a.tsx#A",
    B = "app/b.tsx#B",
    C = "app/c.tsx#C";
  const digest = (c: string) => `b3:${c.repeat(32)}`;
  const imageA = asReleaseImageId(digest("a")),
    imageB = asReleaseImageId(digest("b")),
    imageC = asReleaseImageId(digest("c"));
  const libraryHash = digest("1");
  const recordB = digest("e") as NfRecordId,
    recordC = digest("f") as NfRecordId;
  const unit = (c: string) => digest(c) as NfUnitId;
  const esmBodies = new Map<string, () => unknown>([
    [digest("4"), () => "esm1|"],
    [digest("5"), () => "esm2|"],
    [
      digest("6"),
      () => {
        throw new Error("esm successor failed");
      },
    ],
  ]);

  /**
   * A release: the full ESM roster (by default one slot) and, when named, the interpreted record.
   * `deltas`/`removed` replace the default roster; `library` replaces the served library.
   */
  function manifest(
    imageId: ReleaseImageId,
    predecessorImageId: ReleaseImageId,
    release: {
      record?: string;
      esm?: string;
      deltas?: Readonly<Record<SlotId, string>>;
      removed?: readonly SlotId[];
      library?: string;
    } = {},
  ) {
    const sourceTarget = certifiedSourceTargetV1({
      revision: 1,
      head: { projectId, sessionId: "application", walEpoch: "epoch", seq: 1 },
      rosterId: `b3:${"9".repeat(32)}`,
      acceptedRevisionId: `apr2_b3:${"4".repeat(32)}`,
      acceptedTransitionId: `apt3_b3:${"5".repeat(32)}`,
      correspondenceId: `pci1_b3:${"7".repeat(32)}`,
    });
    const deltas = release.deltas ?? { [ESM]: release.esm ?? digest("4") };
    const library = release.library ?? libraryHash;
    return admitPatchManifest({
      // Each interpreted slot binds a managed action on "srv"; the loader translates it through this.
      serverIdentities: releaseTable(["srv"]),
      imageId,
      compilerExecutionId: imageId,
      predecessorImageId,
      projectId,
      library: [{ url: clientModuleUrl(library), hash: library }],
      cold: { url: clientModuleUrl(imageId), hash: imageId },
      entry: ESM,
      ecosystemTouched: [],
      removed: release.removed ?? [],
      deltas: Object.entries(deltas).map(([slot, hash]) => ({
        slot,
        url: clientModuleUrl(hash),
        hash,
      })),
      sourceTarget,
      ...(release.record === undefined
        ? {}
        : {
            interpreted: { record: { url: clientDataUrl(release.record), hash: release.record } },
          }),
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

  /**
   * A document running ESM slot `Esm` and interpreted slots `A` (rendered) and `B` (defined, not
   * rendered). Interpreted bodies read the installed graph's label and a count the graph holds, as
   * a real interpreter instance holds state outside its slot bodies.
   */
  function harness(
    options: {
      readonly runningInterpretedRecord?: () => string | undefined;
      /** The installed compiler execution: the running client image's. */
      readonly compilerExecutionId?: ReleaseImageId;
    } = {},
  ) {
    const store = installClientExecution();
    const events: string[] = [];
    const imports: string[] = [];
    const graph = { label: "g1" };
    const [count, setCount] = solid.createSignal(0);
    const view = (name: string) => () => () => `${name}:${graph.label}:${count()}|`;
    store._$define(ESM, esmBodies.get(digest("4"))!);
    store._$define(A, view("A1"));
    store._$define(B, view("B1"));
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(() => [store._$ref(ESM)({}), store._$ref(A)({})], host);
    const loader = createPatchLoader({
      initialImageId: imageA,
      libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== libraryHash,
      report: () => {},
      initialSlotHashes: new Map<SlotId, string>([
        [ESM, digest("4")],
        [A, unit("1")],
        [B, unit("2")],
      ]),
      ...(options.runningInterpretedRecord === undefined
        ? {}
        : { runningInterpretedRecord: options.runningInterpretedRecord }),
      ...(options.compilerExecutionId === undefined
        ? {}
        : { initialCompilerExecutionId: options.compilerExecutionId }),
      moduleBroker: {
        importServed: async (ref, attribution) => {
          imports.push(attribution.slot ?? "");
          if (ref.hash === digest("7")) throw new Error("esm import failed");
          return {
            default(client: typeof store) {
              client._$define(attribution.slot!, esmBodies.get(ref.hash)!);
            },
          };
        },
      },
      beginManagedRouterActionBindings: () =>
        Object.freeze({
          bind: (binding: unknown) => {
            events.push(`bind:${(binding as { actionProjectionId: string }).actionProjectionId}`);
            return async () => binding;
          },
          commit() {
            events.push("bindings-commit");
          },
          abort() {
            events.push("bindings-abort");
          },
        }),
    });
    const successor = (
      recordId: NfRecordId,
      next: string,
      slots: Readonly<Record<SlotId, readonly [string, NfUnitId]>>,
      removed: readonly SlotId[] = [],
      fault?: "apply",
    ): InterpretedSlotSuccessor => ({
      recordId,
      slots: new Map(
        Object.entries(slots).map(([slot, [name, key]]) => [
          slot,
          {
            key,
            bindsTransport: true,
            register: (ports) => {
              events.push(`register:${slot}`);
              // The slot's cross-host stub, built through the loader-owned binder.
              ports.bindManagedRouterAction({
                actionProjectionId: slot,
                declarationSiteId: "s0",
                serverReferenceId: "srv",
              });
              return view(name);
            },
          },
        ]),
      ),
      removed,
      graph: () => {
        let previous: string | undefined;
        return {
          apply() {
            events.push(`apply:${next}`);
            if (fault === "apply") throw new Error("graph apply failed");
            previous = graph.label;
            graph.label = next;
          },
          commit() {
            events.push(`commit:${next}`);
          },
          abort() {
            events.push(`abort:${next}`);
            if (previous !== undefined) graph.label = previous;
            previous = undefined;
          },
        };
      },
    });
    /** Render one slot on its own and return its text; the live node is released again. */
    const renderSlot = (slot: SlotId): string => {
      const element = document.createElement("div");
      const release = web.render(() => store._$ref(slot)({}) as Element, element);
      solid.flush();
      const text = element.textContent ?? "";
      release();
      return text;
    };
    const close = () => {
      loader.dispose();
      dispose();
      store.dispose();
      host.remove();
    };
    return { store, host, loader, events, imports, setCount, successor, renderSlot, close };
  }

  it("lands an interpreted-only successor without an import and makes it reachable only at reveal", async () => {
    const { host, loader, events, imports, setCount, successor, renderSlot, close } = harness();
    try {
      setCount(1);
      solid.flush();
      expect(host.textContent).toBe("esm1|A1:g1:1|");
      // B's unit is unchanged: it keeps its landed body and is not registered again.
      const next = successor(recordB, "g2", {
        [A]: ["A2", unit("3")],
        [B]: ["B1", unit("2")],
        [C]: ["C2", unit("4")],
      });
      const handle = await applyReservedPatch(
        loader,
        manifest(imageB, imageA, { record: recordB }),
        next,
      );
      expect(handle.refused).toBe(false);
      expect(handle.failed).toEqual([]);
      expect(imports).toEqual([]);
      expect(events).toEqual([`register:${A}`, `bind:${A}`, `register:${C}`, `bind:${C}`]);
      // Prepared, not revealed: the candidate is not reachable through `_$ref`.
      expect(entryIsDefined(C)).toBe(false);
      expect(host.textContent).toBe("esm1|A1:g1:1|");
      handle.commit();
      expect(events.slice(4)).toEqual([
        "bindings-commit",
        "bindings-commit",
        "apply:g2",
        "commit:g2",
      ]);
      expect(loader.installedImageId).toBe(imageB);
      expect(host.textContent).toBe("esm1|A2:g2:1|");
      expect(entryIsDefined(C)).toBe(true);
      expect(renderSlot(C)).toBe("C2:g2:1|");
      expect(renderSlot(B)).toBe("B1:g2:1|");
      expect(loader.slotHashes.get(A)).toBe(unit("3"));
      expect(loader.slotHashes.get(C)).toBe(unit("4"));
    } finally {
      close();
    }
  });

  it("applies a mixed release only when its ESM patch and interpreted successor name the same record", async () => {
    const { host, loader, events, imports, successor, close } = harness();
    try {
      const slots = { [A]: ["A2", unit("3")], [B]: ["B1", unit("2")] } as const;
      const wrong = await applyReservedPatch(
        loader,
        manifest(imageB, imageA, { record: recordB, esm: digest("5") }),
        successor(recordC, "g3", slots),
      );
      expect(wrong.refused).toBe(true);
      expect(wrong.failed).toEqual([
        expect.objectContaining({
          code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
          params: expect.objectContaining({
            kind: "inapplicable",
            imageId: imageB,
            expected: recordB,
            found: recordC,
          }),
        }),
      ]);
      // A release that names no interpreted record takes no successor either.
      const unnamed = await applyReservedPatch(
        loader,
        manifest(imageB, imageA, { esm: digest("5") }),
        successor(recordB, "g2", slots),
      );
      expect(unnamed.failed).toEqual([
        expect.objectContaining({
          code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
          params: expect.objectContaining({ kind: "inapplicable", expected: "", found: recordB }),
        }),
      ]);
      wrong.commit();
      unnamed.commit();
      // Refused before anything was fetched, staged or observed.
      expect(imports).toEqual([]);
      expect(events).toEqual([]);
      expect(loader.installedImageId).toBe(imageA);
      expect(loader.lastObservedImageId).toBe(imageA);
      expect(host.textContent).toBe("esm1|A1:g1:0|");
      const matched = await applyReservedPatch(
        loader,
        manifest(imageB, imageA, { record: recordB, esm: digest("5") }),
        successor(recordB, "g2", slots),
      );
      expect(matched.failed).toEqual([]);
      expect(imports).toEqual([ESM]);
      expect(host.textContent).toBe("esm1|A1:g1:0|");
      matched.commit();
      expect(loader.installedImageId).toBe(imageB);
      expect(host.textContent).toBe("esm2|A2:g2:0|");
    } finally {
      close();
    }
  });

  it("refuses a release that names an interpreted record when no successor is passed", async () => {
    const { host, loader, events, imports, close } = harness();
    try {
      // Applying only the ESM half would land a release whose interpreted slots never move.
      const unpaired = await applyReservedPatch(
        loader,
        manifest(imageB, imageA, { record: recordB, esm: digest("5") }),
      );
      expect(unpaired.refused).toBe(true);
      expect(unpaired.failed).toEqual([
        expect.objectContaining({
          code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
          params: expect.objectContaining({
            kind: "inapplicable",
            imageId: imageB,
            expected: recordB,
            found: "",
          }),
        }),
      ]);
      unpaired.commit();
      expect(imports).toEqual([]);
      expect(events).toEqual([]);
      expect(loader.installedImageId).toBe(imageA);
      expect(host.textContent).toBe("esm1|A1:g1:0|");
    } finally {
      close();
    }
  });

  it("aborts the whole patch when an interpreted registration throws, leaving the predecessor intact", async () => {
    const { host, loader, events, successor, renderSlot, close } = harness();
    try {
      const base = successor(recordB, "g2", { [A]: ["A2", unit("3")], [C]: ["C2", unit("4")] });
      const next: InterpretedSlotSuccessor = {
        ...base,
        slots: new Map([
          ...base.slots,
          [
            C,
            {
              key: unit("4"),
              bindsTransport: true,
              register: () => {
                events.push(`register:${C}`);
                throw new Error("register failed");
              },
            },
          ],
        ]),
      };
      const handle = await applyReservedPatch(
        loader,
        manifest(imageB, imageA, { record: recordB, esm: digest("5") }),
        next,
      );
      expect(handle.failed).not.toEqual([]);
      expect(() => handle.commit()).toThrow(/KST_ACTIVATION_TRANSACTION_FAILED/);
      expect(events).not.toContain("apply:g2");
      expect(events).not.toContain("commit:g2");
      expect(loader.installedImageId).toBe(imageA);
      expect(host.textContent).toBe("esm1|A1:g1:0|");
      expect(entryIsDefined(C)).toBe(false);
      expect(renderSlot(A)).toBe("A1:g1:0|");
      expect([
        loader.slotHashes.get(ESM),
        loader.slotHashes.get(A),
        loader.slotHashes.has(C),
      ]).toEqual([digest("4"), unit("1"), false]);
    } finally {
      close();
    }
  });

  it("aborts the interpreted successor when an ESM import fails while preparing", async () => {
    const { host, loader, events, successor, close } = harness();
    try {
      const handle = await applyReservedPatch(
        loader,
        manifest(imageB, imageA, { record: recordB, esm: digest("7") }),
        successor(recordB, "g2", { [A]: ["A2", unit("3")], [C]: ["C2", unit("4")] }),
      );
      expect(handle.failed).not.toEqual([]);
      expect(() => handle.commit()).toThrow(/KST_ACTIVATION_TRANSACTION_FAILED/);
      expect(events).not.toContain("apply:g2");
      expect(events).not.toContain("commit:g2");
      expect(events.filter((row) => row.startsWith("bindings-commit"))).toEqual([]);
      expect(loader.installedImageId).toBe(imageA);
      expect(host.textContent).toBe("esm1|A1:g1:0|");
      expect(entryIsDefined(C)).toBe(false);
      expect([
        loader.slotHashes.get(ESM),
        loader.slotHashes.get(A),
        loader.slotHashes.has(C),
      ]).toEqual([digest("4"), unit("1"), false]);
    } finally {
      close();
    }
  });

  it("aborts both halves of a failed mixed apply, restoring predecessor slots, registrations, stubs and state", async () => {
    const { host, loader, events, successor, setCount, renderSlot, close } = harness();
    try {
      setCount(2);
      solid.flush();
      // The ESM successor throws at reveal; the interpreted successor writes A, adds C and removes B.
      const failing = await applyReservedPatch(
        loader,
        manifest(imageB, imageA, { record: recordB, esm: digest("6") }),
        successor(recordB, "g2", { [A]: ["A2", unit("3")], [C]: ["C2", unit("4")] }, [B]),
      );
      expect(failing.failed).toEqual([]);
      expect(() => failing.commit()).toThrow();
      expect(events).toContain("apply:g2");
      expect(events).not.toContain("commit:g2");
      expect(events.at(-1)).toBe("bindings-abort");
      expect(events.filter((row) => row === "abort:g2").length).toBeGreaterThan(0);
      expect(loader.installedImageId).toBe(imageA);
      expect(loader.failedSuccessorId).toBe(imageB);
      expect(host.textContent).toBe("esm1|A1:g1:2|");
      expect(entryIsDefined(B)).toBe(true);
      expect(renderSlot(B)).toBe("B1:g1:2|");
      expect(entryIsDefined(C)).toBe(false);
      expect([
        loader.slotHashes.get(A),
        loader.slotHashes.get(B),
        loader.slotHashes.has(C),
      ]).toEqual([unit("1"), unit("2"), false]);
      expect([...loader.failedSlots].sort()).toEqual([A, B, C, ESM].sort());
      setCount(3);
      solid.flush();
      expect(host.textContent).toBe("esm1|A1:g1:3|");

      // The interpreted graph refusing its apply aborts the ESM half with it.
      const refused = await applyReservedPatch(
        loader,
        manifest(imageB, imageA, { record: recordB, esm: digest("5") }),
        successor(recordB, "g2", { [A]: ["A2", unit("3")] }, [B], "apply"),
      );
      expect(() => refused.commit()).toThrow("graph apply failed");
      expect(loader.installedImageId).toBe(imageA);
      expect(host.textContent).toBe("esm1|A1:g1:3|");
      expect(entryIsDefined(B)).toBe(true);

      // A successor that writes and removes the same slots installs and unregisters B.
      const retry = await applyReservedPatch(
        loader,
        manifest(imageC, imageA, { record: recordC, esm: digest("5") }),
        successor(recordC, "g3", { [A]: ["A3", unit("7")], [C]: ["C3", unit("8")] }, [B]),
      );
      expect(retry.failed).toEqual([]);
      retry.commit();
      expect(loader.installedImageId).toBe(imageC);
      expect(loader.failedSuccessorId).toBe(null);
      expect(host.textContent).toBe("esm2|A3:g3:3|");
      expect(entryIsDefined(B)).toBe(false);
      expect(loader.slotHashes.has(B)).toBe(false);
      expect(renderSlot(C)).toBe("C3:g3:3|");
    } finally {
      close();
    }
  });

  it("hands a slot between the halves when its module changes executor, and refuses a slot both halves write", async () => {
    const { host, loader, imports, successor, renderSlot, close } = harness();
    try {
      // Both halves write B: one slot, two owners.
      const conflict = await applyReservedPatch(
        loader,
        manifest(imageB, imageA, {
          record: recordB,
          deltas: { [ESM]: digest("4"), [B]: digest("5") },
        }),
        successor(recordB, "g2", { [A]: ["A1", unit("1")], [B]: ["B2", unit("5")] }),
      );
      expect(conflict.failed).toEqual([
        expect.objectContaining({
          code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
          params: expect.objectContaining({ kind: "shape", slot: B }),
        }),
      ]);
      expect(imports).toEqual([]);

      // B moves to ESM: the interpreted half removes it and the ESM half writes it.
      const toEsm = await applyReservedPatch(
        loader,
        manifest(imageB, imageA, {
          record: recordB,
          deltas: { [ESM]: digest("4"), [B]: digest("5") },
        }),
        successor(recordB, "g2", { [A]: ["A1", unit("1")] }, [B]),
      );
      expect(toEsm.failed).toEqual([]);
      expect(imports).toEqual([B]);
      toEsm.commit();
      expect(loader.installedImageId).toBe(imageB);
      expect(entryIsDefined(B)).toBe(true);
      expect(renderSlot(B)).toBe("esm2|");
      expect(loader.slotHashes.get(B)).toBe(digest("5"));

      // Esm moves to the interpreter: the ESM half removes it and the interpreted half writes it.
      const toInterpreter = await applyReservedPatch(
        loader,
        manifest(imageC, imageB, { record: recordC, deltas: { [B]: digest("5") }, removed: [ESM] }),
        successor(recordC, "g3", { [A]: ["A1", unit("1")], [ESM]: ["E3", unit("9")] }),
      );
      expect(toInterpreter.failed).toEqual([]);
      toInterpreter.commit();
      expect(loader.installedImageId).toBe(imageC);
      // The written slot re-ran with the interpreted body; unchanged A reads the moved graph.
      expect(host.textContent?.startsWith("E3:g3:0|")).toBe(true);
      expect(renderSlot(A)).toBe("A1:g3:0|");
      expect(loader.slotHashes.get(ESM)).toBe(unit("9"));
    } finally {
      close();
    }
  });

  it("requests the document reload for a library change before it asks for the interpreted half", async () => {
    const { loader, events, imports, close } = harness();
    try {
      for (const record of [undefined, recordB]) {
        const handle = await applyReservedPatch(
          loader,
          manifest(imageB, imageA, {
            ...(record === undefined ? {} : { record }),
            library: digest("2"),
          }),
        );
        expect(handle.refused).toBe(true);
        expect(handle.failed).toEqual([
          expect.objectContaining({
            code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
            params: expect.objectContaining({ kind: "reload-required" }),
          }),
        ]);
      }
      expect([imports, events]).toEqual([[], []]);
      expect(loader.installedImageId).toBe(imageA);
    } finally {
      close();
    }
  });

  it("keeps the execution for a release of the running client image and record", async () => {
    // A comment edit or a revert to the running source: the next head names the same image and
    // record, so nothing is fetched, landed or re-run.
    const recordA = digest("d") as NfRecordId;
    const { host, loader, events, imports, close } = harness({
      runningInterpretedRecord: () => recordA,
      compilerExecutionId: imageA,
    });
    try {
      const same = await applyReservedPatch(loader, manifest(imageA, imageA, { record: recordA }));
      expect(same.failed).toEqual([]);
      expect(same.retainsExecution).toBe(true);
      same.commit();
      expect(loader.installedImageId).toBe(imageA);
      expect(host.textContent).toBe("esm1|A1:g1:0|");
      expect(imports).toEqual([]);
      expect(events).toEqual([]);
    } finally {
      close();
    }
  });

  it("applies an ESM-only release over the running record without a successor and refuses one naming another", async () => {
    const recordA = digest("d") as NfRecordId;
    const { host, loader, events, close } = harness({ runningInterpretedRecord: () => recordA });
    try {
      const unchanged = await applyReservedPatch(
        loader,
        manifest(imageB, imageA, { record: recordA, esm: digest("5") }),
      );
      expect(unchanged.failed).toEqual([]);
      unchanged.commit();
      expect(loader.installedImageId).toBe(imageB);
      expect(host.textContent).toBe("esm2|A1:g1:0|");
      // Nothing interpreted re-landed or moved (the ESM module's own binder still commits).
      expect(events.filter((row) => row !== "bindings-commit")).toEqual([]);
      const other = await applyReservedPatch(
        loader,
        manifest(imageC, imageB, { record: recordB, esm: digest("4") }),
      );
      expect(other.failed).toEqual([
        expect.objectContaining({
          code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
          params: expect.objectContaining({
            kind: "inapplicable",
            expected: recordB,
            found: recordA,
          }),
        }),
      ]);
      // Naming no record over a running interpreter instance needs its retirement.
      const unnamed = await applyReservedPatch(
        loader,
        manifest(imageC, imageB, { esm: digest("4") }),
      );
      expect(unnamed.failed).toEqual([
        expect.objectContaining({
          code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
          params: expect.objectContaining({ kind: "inapplicable", expected: "", found: recordA }),
        }),
      ]);
      expect(loader.installedImageId).toBe(imageB);
    } finally {
      close();
    }
  });
});

describe("interpreted release that replaces or retires the running instance", () => {
  const APP = "app/main.tsx#App" as SlotId;
  const MAIN =
    'import { Child } from "./child"; export default function App() { return <section><Child /></section>; }';
  const CHILD = (statement: string, label: string) =>
    `let n = 0;\n${statement}\nexport function Child() { return <b>${label}</b>; }`;
  const esmBody = `b3:${"6".repeat(32)}`;

  /** A document running `files` as its NF record, rendering the `App` entry slot. */
  async function opened(files: Files) {
    const running = await issued(files);
    const store = installClientExecution();
    const clientStore = store._$clientStore!;
    const cold = await install(running.prepared, clientStore, { ref: store._$ref });
    defineInterpretedSlots(cold.successor, store, noPorts);
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(() => store._$ref(APP)({}) as Element, host);
    const loader = createPatchLoader({
      initialImageId: imageA,
      libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== libraryHash,
      report: () => {},
      initialSlotHashes: slotKeysOf(cold.successor),
      moduleBroker: {
        importServed: async (_ref, attribution) => ({
          default(client: typeof store) {
            client._$define(attribution.slot!, () => "esm app");
          },
        }),
      },
      runningInterpretedRecord: () => runningInterpretedRecord(clientStore),
    });
    const close = () => {
      loader.dispose();
      dispose();
      store.dispose();
      host.remove();
    };
    return {
      running,
      store,
      clientStore,
      host,
      loader,
      slots: [...cold.successor.slots.keys()],
      close,
    };
  }

  it("rolls back a failed render when a patch replaces the interpreted instance", async () => {
    const { running, store, clientStore, host, loader, close } = await opened({
      "app/main.tsx": MAIN,
      "app/child.tsx": CHILD("n = 1;", "last good"),
    });
    try {
      const next = await issued(
        {
          "app/main.tsx": MAIN,
          "app/child.tsx":
            "let n = 0; n = 2; export function Child() { const bad = undefined; bad(); return <b>unreachable</b>; }",
        },
        { seq: 1 },
      );
      const installed = await install(next.prepared, clientStore, {
        ref: store._$ref,
        correspondence: accepted(running.prepared, next.prepared),
      });
      expect(installed.successor.replacesInstance).toBe(true);
      const update = await applyReservedPatch(
        loader,
        patchManifest(imageB, imageA, next.prepared.id),
        installed.successor,
      );
      expect(update.failed).toEqual([]);
      expect(() => update.commit()).toThrow();
      solid.flush();
      expect(loader.installedImageId).toBe(imageA);
      expect(runningInterpretedRecord(clientStore)).toBe(running.prepared.id);
      expect(host.textContent).toBe("last good");
      expect(host.querySelector("[data-component-error]")).toBeNull();

      const repaired = await issued(
        { "app/main.tsx": MAIN, "app/child.tsx": CHILD("n = 2;", "repaired") },
        { seq: 2 },
      );
      const retry = await install(repaired.prepared, clientStore, {
        ref: store._$ref,
        correspondence: accepted(running.prepared, repaired.prepared),
      });
      const fix = await applyReservedPatch(
        loader,
        patchManifest(imageC, imageA, repaired.prepared.id),
        retry.successor,
      );
      expect(fix.failed).toEqual([]);
      fix.commit();
      solid.flush();
      expect(loader.installedImageId).toBe(imageC);
      expect(host.textContent).toBe("repaired");
    } finally {
      close();
      solid.resetErrorHalt();
    }
  });

  for (const [statement, replaces] of [
    ["n = 1;", false],
    ["n = 2;", true],
  ] as const) {
    it(`re-runs the views of unchanged units when the successor ${replaces ? "replaces the instance (KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE)" : "updates in place"}`, async () => {
      const { store, clientStore, host, loader, slots, close } = await opened({
        "app/main.tsx": MAIN,
        "app/child.tsx": CHILD("n = 1;", "one"),
      });
      try {
        expect(host.innerHTML).toBe("<section><b>one</b></section>");
        const next = await issued(
          { "app/main.tsx": MAIN, "app/child.tsx": CHILD(statement, "two") },
          { seq: 1 },
        );
        const installed = await install(next.prepared, clientStore, {
          ref: store._$ref,
          correspondence: null,
        });
        expect(installed.successor.replacesInstance).toBe(replaces);
        const handle = await applyReservedPatch(
          loader,
          patchManifest(imageB, imageA, next.prepared.id),
          installed.successor,
        );
        expect(handle.failed).toEqual([]);
        // In place only the child's unit re-lands; a replaced instance re-runs every slot.
        expect(handle.landed.includes(APP)).toBe(replaces);
        if (replaces) expect([...handle.landed].sort()).toEqual([...slots].sort());
        handle.commit();
        // The release notification (a microtask after the commit) reads the release's unit:
        // the reconcile read does not wait for a fresh instance's first render.
        expect(runningUnitV1(clientStore, "app/child.tsx")?.moduleId).toBe(
          next.prepared.units.get("app/child.tsx")!.unit.moduleId,
        );
        solid.flush();
        expect(loader.installedImageId).toBe(imageB);
        expect(host.innerHTML).toBe("<section><b>two</b></section>");
        expect(runningInterpretedRecord(clientStore)).toBe(next.prepared.id);
      } finally {
        close();
      }
    });
  }

  it("re-runs the readers of an import retargeted to another interpreted module's same-named export", async () => {
    const target = (tag: string) =>
      `export function title() { return "${tag}"; } export const KIND = "kind ${tag}";`;
    // `first` is a module-level value computed through the import; `App` reads the import on each run.
    const files = (from: string): Files => ({
      "app/a.tsx": target("a"),
      "app/b.tsx": target("b"),
      "app/main.tsx": `import { KIND, title } from "./${from}"; const first = title(); export default function App() { return <p>{title() + ", " + KIND + ", " + first}</p>; }`,
    });
    const running = await issued(files("a"));
    const store = installClientExecution();
    const clientStore = store._$clientStore!;
    const cold = await install(running.prepared, clientStore, { ref: store._$ref });
    defineInterpretedSlots(cold.successor, store, noPorts);
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(() => store._$ref(APP)({}) as Element, host);
    const loader = createPatchLoader({
      initialImageId: imageA,
      libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== libraryHash,
      report: () => {},
      initialSlotHashes: slotKeysOf(cold.successor),
      moduleBroker: { importServed: async () => ({ default() {} }) },
      runningInterpretedRecord: () => runningInterpretedRecord(clientStore),
    });
    try {
      expect(host.textContent).toBe("a, kind a, a");
      const next = await issued(files("b"), { seq: 1 });
      const installed = await install(next.prepared, clientStore, {
        ref: store._$ref,
        correspondence: accepted(running.prepared, next.prepared),
      });
      // No declaration changed: only the import's target did, and its readers are the affected set.
      expect(installed.successor.replacesInstance).toBe(false);
      const handle = await applyReservedPatch(
        loader,
        patchManifest(imageB, imageA, next.prepared.id),
        installed.successor,
      );
      expect(handle.failed).toEqual([]);
      handle.commit();
      solid.flush();
      expect(interpretedGraphOf(clientStore).handle.lastUpdate).toMatchObject({
        ok: true,
        changed: [],
        removed: [],
        affected: expect.arrayContaining([
          { modulePath: "app/main.tsx", localName: "first" },
          { modulePath: "app/main.tsx", localName: "App" },
        ]),
      });
      expect(host.textContent).toBe("b, kind b, b");
    } finally {
      loader.dispose();
      dispose();
      store.dispose();
      host.remove();
    }
  });

  // This case passes without the row's module path: the application client places each ESM module in
  // its own partition, so the retargeted row already named another partition. It pins that outcome.
  it("replaces the instance when an import is retargeted to another ESM module's same-named export", async () => {
    const esm = (tag: string) =>
      `"use esm"; export function title() { return "${tag}"; } export const KIND = "kind ${tag}";`;
    // `first` is a module-level value computed through the import; `App` reads the import on each run.
    const files = (from: string): Files => ({
      "app/a.tsx": esm("a"),
      "app/b.tsx": esm("b"),
      "app/main.tsx": `import { KIND, title } from "./${from}"; const first = title(); export default function App() { return <p>{title() + ", " + KIND + ", " + first}</p>; }`,
    });
    const running = await issued(files("a"));
    const store = installClientExecution();
    const clientStore = store._$clientStore!;
    for (const tag of ["a", "b"]) {
      const path = `app/${tag}.tsx`;
      const scope = {
        [moduleScopeBindingName(path, "title")]: () => tag,
        [moduleScopeBindingName(path, "KIND")]: `kind ${tag}`,
      };
      store._$define(moduleScopeSlot(path), () => scope);
    }
    const cold = await install(running.prepared, clientStore, { ref: store._$ref });
    defineInterpretedSlots(cold.successor, store, noPorts);
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(() => store._$ref(APP)({}) as Element, host);
    const loader = createPatchLoader({
      initialImageId: imageA,
      libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== libraryHash,
      report: () => {},
      initialSlotHashes: slotKeysOf(cold.successor),
      moduleBroker: { importServed: async () => ({ default() {} }) },
      runningInterpretedRecord: () => runningInterpretedRecord(clientStore),
    });
    try {
      expect(host.textContent).toBe("a, kind a, a");
      const next = await issued(files("b"), { seq: 1 });
      const installed = await install(next.prepared, clientStore, {
        ref: store._$ref,
        correspondence: accepted(running.prepared, next.prepared),
      });
      // The external roster names another module: no in-place update keeps the cells bound to `app/a.tsx`.
      expect(installed.successor.replacesInstance).toBe(true);
      const handle = await applyReservedPatch(
        loader,
        patchManifest(imageB, imageA, next.prepared.id),
        installed.successor,
      );
      expect(handle.failed).toEqual([]);
      handle.commit();
      solid.flush();
      expect(runningInterpretedRecord(clientStore)).toBe(next.prepared.id);
      expect(host.textContent).toBe("b, kind b, b");
    } finally {
      loader.dispose();
      dispose();
      store.dispose();
      host.remove();
    }
  });

  it("retires the running interpreter instance when a release names no record, removing its slots in the same transaction", async () => {
    const { running, clientStore, host, loader, slots, close } = await opened({
      "app/main.tsx": MAIN,
      "app/child.tsx": CHILD("n = 1;", "one"),
    });
    try {
      const sourceTarget = certifiedSourceTargetV1({
        revision: 1,
        head: { projectId, sessionId: "application", walEpoch: "epoch", seq: 1 },
        rosterId: `b3:${"9".repeat(32)}`,
        acceptedRevisionId: `apr2_b3:${"4".repeat(32)}`,
        acceptedTransitionId: `apt3_b3:${"5".repeat(32)}`,
        correspondenceId: `pci1_b3:${"7".repeat(32)}`,
      });
      // Every module became ESM: the ESM half writes the entry slot and names no interpreted record.
      const esmOnly = admitPatchManifest({
        imageId: imageB,
        compilerExecutionId: imageB,
        predecessorImageId: imageA,
        projectId,
        library: [{ url: clientModuleUrl(libraryHash), hash: libraryHash }],
        cold: { url: clientModuleUrl(imageB), hash: imageB },
        entry: APP,
        ecosystemTouched: [],
        removed: [],
        deltas: [{ slot: APP, url: clientModuleUrl(esmBody), hash: esmBody }],
        sourceTarget,
        applicationPlan: currentClientApplicationPlanV1({
          revision: 1,
          sourceTarget,
          imageId: imageB,
          predecessorImageId: imageA,
          bindings: [],
          renames: [],
          disposals: [],
        }),
        signalPlan: emptyRuntimeSignalPlanV1(sourceTarget, imageB, imageA),
      });
      const unretired = await applyReservedPatch(loader, esmOnly);
      expect(unretired.failed).toEqual([
        expect.objectContaining({
          code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
          params: expect.objectContaining({
            kind: "inapplicable",
            expected: "",
            found: running.prepared.id,
          }),
        }),
      ]);
      const retirement = retireInterpreterInstance(clientStore)!;
      expect(retirement.recordId).toBeNull();
      expect([...retirement.removed].sort()).toEqual([...slots].sort());
      const handle = await applyReservedPatch(loader, esmOnly, retirement);
      expect(handle.failed).toEqual([]);
      handle.commit();
      solid.flush();
      expect(host.textContent).toBe("esm app");
      expect(runningInterpretedRecord(clientStore)).toBeUndefined();
      expect(interpretedGraphOf(clientStore).slots.size).toBe(0);
      for (const slot of slots.filter((slot) => slot !== APP)) {
        expect(entryIsDefined(slot)).toBe(false);
        expect(loader.slotHashes.has(slot)).toBe(false);
      }
      expect(loader.slotHashes.get(APP)).toBe(esmBody);
      expect(retireInterpreterInstance(clientStore)).toBeUndefined();
    } finally {
      close();
    }
  });
});

/** Record work counter calls (`@karst/crypto/work`) made while `run` settles. */
async function countingAsync<T>(
  run: () => Promise<T>,
): Promise<{ readonly value: T; readonly calls: (name: string) => number }> {
  const calls = new Map<string, number>();
  const host = globalThis as { __karstWorkSinkV1?: unknown };
  const before = host.__karstWorkSinkV1;
  host.__karstWorkSinkV1 = {
    count: (name: string, amount: number) => calls.set(name, (calls.get(name) ?? 0) + amount),
    span: () => undefined,
    mark: () => undefined,
  };
  try {
    return { value: await run(), calls: (name) => calls.get(name) ?? 0 };
  } finally {
    host.__karstWorkSinkV1 = before;
  }
}

describe("a warm install reuses the host preparation of unchanged units", () => {
  const MAIN =
    'import { createSignal } from "solid-js"; import { Child } from "./child"; export default function App() { const [count, setCount] = createSignal(0); return <section><button onClick={() => setCount(count() + 1)}>{count()}</button><Child /></section>; }';
  const CHILD = (label: string) => `export function Child() { return <b>${label}</b>; }`;

  /** The exchange: the record, the units the running record lacks, and the page's retained units. */
  function againstRetained(
    prepared: PreparedNfRecord,
    retained: ReadonlyMap<NfUnitId, ReturnType<typeof decodeNfUnitV1>>,
  ) {
    const { recordId, record } = delivered(prepared);
    const units = new Map(
      [...prepared.units.values()]
        .filter((row) => !retained.has(row.id))
        .map((row) => [row.id, decodeNfUnitV1(row.bytes, { verify: "issuer" })]),
    );
    return { recordId, record, units, retained };
  }

  it("qualifies and binds origins only for the changed unit, and keeps the unchanged page's counter", async () => {
    const before = (
      await issued({ "app/main.tsx": MAIN, "app/child.tsx": CHILD("one") }, { seq: 0 })
    ).prepared;
    const after = (
      await issued({ "app/main.tsx": MAIN, "app/child.tsx": CHILD("two") }, { seq: 1 })
    ).prepared;
    expect(after.record.siteRosterId).not.toBeNull();
    expect(after.record.siteRosterId).not.toBe(before.record.siteRosterId);
    const store = installClientExecution();
    const facet = store._$clientStore!;
    const cold = await countingAsync(() => install(before, facet, { ref: store._$ref }));
    expect(cold.calls("nf.qualify-unit-host.checked")).toBe(2);
    expect(cold.calls("client-runtime.interpreted-origins.bound")).toBe(2);
    defineInterpretedSlots(cold.value.successor, store, noPorts);
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(
      () => store._$ref("app/main.tsx#App" as SlotId)({}) as Element,
      host,
    );
    const loader = createPatchLoader({
      initialImageId: imageA,
      libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== libraryHash,
      report: () => {},
      initialSlotHashes: slotKeysOf(cold.value.successor),
      moduleBroker: { importServed: async () => ({ default() {} }) },
    });
    try {
      host.querySelector("button")!.click();
      solid.flush();
      expect(host.textContent).toBe("1one");
      const warm = await countingAsync(() =>
        installInterpreterInstance({
          kind: "application",
          ...againstRetained(after, cold.value.units),
          library: native,
          importLibrary: importNative,
          store: facet,
          ref: store._$ref,
          correspondence: accepted(before, after),
        }),
      );
      // Only app/child.tsx changed: one unit qualified, one reused; one unit's origins bound.
      expect(warm.calls("nf.qualify-unit-host.checked")).toBe(1);
      expect(warm.calls("nf.qualify-unit-host.reused")).toBe(1);
      expect(warm.calls("client-runtime.interpreted-origins.bound")).toBe(1);
      expect(warm.calls("client-runtime.interpreted-origins.reused")).toBe(1);
      expect(warm.calls("client-runtime.interpreted-prepare.registry-reused")).toBe(1);
      // Only the changed unit's record rows are read.
      expect(warm.calls("nf.consumed-key.computed")).toBe(1);
      const running = interpretedGraphOf(facet).prepared!;
      expect(warm.value.prepared.registry).toBe(running.registry);
      // The unchanged unit keeps its admitted node and its origin ids; the execution is fresh qualification's.
      expect(warm.value.prepared.units.get("app/main.tsx")).toBe(running.units.get("app/main.tsx"));
      const mainOrigins = (prepared: typeof running) =>
        prepared.sourceOrigins!.origins.filter((row) => row.modulePath === "app/main.tsx");
      expect(mainOrigins(warm.value.prepared)).toEqual(mainOrigins(running));
      const fresh = await install(after, { routerNotFound: nativeRouterNotFoundV1 }, {});
      expect(warm.value.prepared.execution.executionId).toBe(fresh.prepared.execution.executionId);
      expect(warm.value.prepared.sourceOrigins!.origins).toEqual(
        fresh.prepared.sourceOrigins!.origins,
      );
      const update = await applyReservedPatch(
        loader,
        patchManifest(imageB, imageA, after.id),
        warm.value.successor,
      );
      expect(update.failed).toEqual([]);
      update.commit();
      solid.flush();
      expect(runningInterpretedRecord(facet)).toBe(after.id);
      expect(host.textContent).toBe("1two");
    } finally {
      loader.dispose();
      dispose();
      store.dispose();
      host.remove();
    }
  });

  it("assembles, qualifies, binds origins and plans only the edited unit, independent of record size", async () => {
    const files = (pages: number, label: string): Files => {
      const names = Array.from({ length: pages }, (_, index) => `Page${index}`);
      const out: Record<string, string> = {
        "app/main.tsx": `import { createSignal } from "solid-js"; ${names.map((name) => `import { ${name} } from "./${name.toLowerCase()}";`).join(" ")} export default function App() { const [count, setCount] = createSignal(0); return <section><button onClick={() => setCount(count() + 1)}>{count()}</button>${names.map((name) => `<${name} />`).join("")}</section>; }`,
      };
      names.forEach((name, index) => {
        out[`app/${name.toLowerCase()}.tsx`] =
          `export function ${name}() { return <b>${index === 0 ? label : name}</b>; }`;
      });
      return out;
    };
    const work: Record<number, Record<string, number>> = {};
    for (const pages of [2, 12]) {
      const before = (await issued(files(pages, "one"), { seq: 0 })).prepared;
      const after = (await issued(files(pages, "two"), { seq: 1 })).prepared;
      expect(after.record.units).toHaveLength(pages + 1);
      const store = installClientExecution();
      const facet = store._$clientStore!;
      const cold = await install(before, facet, { ref: store._$ref });
      defineInterpretedSlots(cold.successor, store, noPorts);
      const host = document.createElement("div");
      document.body.append(host);
      const dispose = web.render(
        () => store._$ref("app/main.tsx#App" as SlotId)({}) as Element,
        host,
      );
      const loader = createPatchLoader({
        initialImageId: imageA,
        libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== libraryHash,
        report: () => {},
        initialSlotHashes: slotKeysOf(cold.successor),
        moduleBroker: { importServed: async () => ({ default() {} }) },
      });
      try {
        host.querySelector("button")!.click();
        solid.flush();
        expect(host.textContent).toMatch(/^1one/);
        const warm = await countingAsync(() =>
          installInterpreterInstance({
            kind: "application",
            ...againstRetained(after, cold.units),
            library: native,
            importLibrary: importNative,
            store: facet,
            ref: store._$ref,
            correspondence: accepted(before, after),
          }),
        );
        const update = await countingAsync(() =>
          applyReservedPatch(loader, patchManifest(imageB, imageA, after.id), warm.value.successor),
        );
        expect(update.value.failed).toEqual([]);
        update.value.commit();
        solid.flush();
        expect(host.textContent).toMatch(/^1two/);
        const names = [
          "nf.view-assembly.units-assembled",
          "nf.qualify-unit-host.checked",
          "nf.consumed-key.computed",
          "client-runtime.interpreted-origins.bound",
          "interp.update-plan.modules-compared",
        ];
        work[pages] = Object.fromEntries(
          names.map((name) => [name, warm.calls(name) + update.calls(name)]),
        );
        // Every other unit is taken by reference: assembled pieces, qualification and origins reused.
        expect(warm.calls("nf.view-assembly.units-reused")).toBe(pages);
        expect(warm.calls("nf.qualify-unit-host.reused")).toBe(pages);
      } finally {
        loader.dispose();
        dispose();
        store.dispose();
        host.remove();
      }
    }
    // One edited unit: the same bounded work at 3 and 13 modules.
    expect(work[2]).toEqual({
      "nf.view-assembly.units-assembled": 1,
      "nf.qualify-unit-host.checked": 1,
      "nf.consumed-key.computed": 1,
      "client-runtime.interpreted-origins.bound": 1,
      "interp.update-plan.modules-compared": 1,
    });
    expect(work[12]).toEqual(work[2]);
  });

  it("releases the running interpreter instance and its reuse caches when the store is disposed", async () => {
    const { prepared } = await issued({ "app/main.tsx": MAIN, "app/child.tsx": CHILD("one") });
    let retire = () => {};
    const store = {
      routerNotFound: nativeRouterNotFoundV1,
      onDispose: (dispose: () => void) => {
        retire = dispose;
      },
    };
    const { successor } = await install(prepared, store);
    defineInterpretedSlots(successor, slotTable().client, noPorts);
    expect(interpretedGraphOf(store).prepared?.recordId).toBe(prepared.id);
    retire();
    expect(runningInterpretedRecord(store)).toBeUndefined();
    expect(interpretedGraphOf(store).prepared).toBeUndefined();
    expect(interpretedGraphOf(store).unitCells.size).toBe(0);
    // A later install into the disposed store reuses nothing: every unit is qualified again.
    const again = await countingAsync(() => install(prepared, store));
    expect(again.calls("nf.qualify-unit-host.reused")).toBe(0);
  });
});
