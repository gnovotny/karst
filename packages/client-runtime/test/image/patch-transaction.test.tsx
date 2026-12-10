import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createComponent,
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  Errored,
  flush,
  For,
  isPending,
  Loading,
  resetErrorHalt,
  slotAccessor,
  createSlotNode,
  swapSlotBody,
  type Component,
  type SlotNode,
} from "solid-js";
import { render } from "@solidjs/web";

import {
  admitPatchManifest,
  asReleaseImageId,
  certifiedSourceTargetV1,
  clientModuleUrl,
  currentClientApplicationPlanV1,
  emptyRuntimeSignalPlanV1,
  type ClientDiagnosticParams,
  type SiteRecord,
  type PatchManifest,
  type SlotId,
} from "@karst/atlas";

import {
  anySlotFailing,
  clearFaults,
  wrapBody,
  ClientExecutionError,
  clientFaults,
  setClientDiagnosticSink,
} from "../../src/image/faults";
import {
  currentClient,
  installClientExecution,
  type ClientExecutionContext,
} from "../../src/image/install";
import { createServerIdentityCell } from "../../src/image/server-identities";
import { producerFault } from "@karst/server-operation/query";
import { serverIdentities } from "./server-identities-fixture";
import {
  managedQueryReadBinderFor,
  type ManagedQueryRead,
} from "../../src/image/managed-query-read";
import {
  KST_SITE_IDENTITY_CORRESPONDENCE_INVALID,
  KST_ACTIVATION_TRANSACTION_FAILED,
} from "../../src/image/patch-codes";
import { createPatchLoader, LoaderFailure } from "../../src/image/patch-loader";
import {
  beginPatch,
  slotOfNode,
  type PatchTransaction,
  type PatchWriteSet,
} from "../../src/image/patch-transaction";
import { latest } from "solid-js";
import * as registryRuntime from "../../src/image/registry";
import { clearSiteTables, resolveSite, setSiteModuleUrl } from "../../src/image/sites";

const S0: SlotId = "app/main.tsx#S0";
const S1: SlotId = "app/main.tsx#S1";
const S2: SlotId = "app/main.tsx#S2";
const S3: SlotId = "app/main.tsx#S3";
const S4: SlotId = "app/main.tsx#S4";
const S5: SlotId = "app/main.tsx#S5";
const S8: SlotId = "app/main.tsx#S8";

const PATCH_QUERY = Object.freeze({ queryId: "query-patch" });
/** The release table a store serving the patch query reads its version from. */
const PATCH_EXECUTION = Object.freeze({
  identities: createServerIdentityCell(
    serverIdentities({
      queries: [
        {
          queryId: "query-patch",
          queryVersion: "query-patch-v1",
          sourceServerReferenceId: "ref-patch",
          routerKey: "query-patch",
          declarationId: "query-patch-site",
        },
      ],
    }),
  ),
});

/** Binds and opens the patch query's managed read the way an emitted module does; call it under an owner. */
function openPatchQuery(
  store: ClientExecutionContext,
  owner: SlotId = S0,
  occurrence = "query-patch-use",
): ManagedQueryRead<string> {
  const [open] = managedQueryReadBinderFor(store)([
    {
      admission: { ...PATCH_QUERY, arguments: { elements: [] }, result: { kind: "string" } },
      options: { owner, occurrence, target: PATCH_QUERY },
    },
  ]);
  return open!() as ManagedQueryRead<string>;
}
const SIX = [S0, S1, S2, S3, S4, S5] as const;
const T6_WRITE = [S0, S1, S3, S5] as const;

type SlotAccessor = () => unknown;
type TestEntry = {
  body: unknown;
  sites: object;
  live: Set<SlotNode<unknown>>;
  removed: boolean;
};
type TestRegistry = { get(id: SlotId): TestEntry | undefined };

const mounted = new Set<() => void>();

function mount(fn: () => unknown): { host: HTMLElement; dispose: () => void } {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const disposeRender = render(() => fn() as never, host);
  const dispose = () => {
    if (!mounted.delete(dispose)) return;
    disposeRender();
    host.remove();
  };
  mounted.add(dispose);
  return { host, dispose };
}

function unwrapStatusError(error: unknown): unknown {
  let current = error;
  const seen = new Set<unknown>();
  while (
    current instanceof Error &&
    "cause" in current &&
    current.cause !== undefined &&
    !seen.has(current.cause)
  ) {
    seen.add(current);
    current = current.cause;
  }
  return current;
}

function testRegistry(store: ClientExecutionContext): TestRegistry {
  return (
    registryRuntime as unknown as {
      registryForStore(store: ClientExecutionContext): TestRegistry;
    }
  ).registryForStore(store);
}

function entry(store: ClientExecutionContext, id: SlotId): TestEntry {
  const found = testRegistry(store).get(id);
  if (!found) throw new Error(`test setup: missing registry entry ${id}`);
  return found;
}

function firstNode(store: ClientExecutionContext, id: SlotId): SlotNode<unknown> {
  const node = entry(store, id).live.values().next().value;
  if (!node) throw new Error(`test setup: slot ${id} has no live node`);
  return node;
}

function begin(store: ClientExecutionContext, ws: PatchWriteSet): { tx: PatchTransaction } {
  return {
    tx: beginPatch(ws, { store, report: () => undefined }),
  };
}

function instantiate(store: ClientExecutionContext, id: SlotId, props: unknown = {}): SlotAccessor {
  return store._$ref(id)(props) as SlotAccessor;
}

async function drainAsync(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  flush();
}

type SixGraph = {
  store: ClientExecutionContext;
  host: HTMLElement;
  accessors: Map<SlotId, SlotAccessor>;
  oldCells: readonly string[];
  newCells: readonly string[];
  newBodies: ReadonlyMap<SlotId, () => unknown>;
  dependencyAccessors: ReadonlyMap<SlotId, readonly SlotAccessor[]>;
  cells(): string[];
};

function sixGraph(useLatest: boolean): SixGraph {
  const store = installClientExecution();
  const accessors = new Map<SlotId, SlotAccessor>();
  const dependencyAccessors = new Map<SlotId, SlotAccessor[]>();
  const dependency = (owner: SlotId, id: SlotId) => {
    const value = createComponent(store._$ref(id) as Component, {});
    if (typeof value === "function") {
      const owned = dependencyAccessors.get(owner) ?? [];
      owned.push(value as SlotAccessor);
      dependencyAccessors.set(owner, owned);
    }
    return value;
  };
  const bodies = (version: "A" | "B") =>
    new Map<SlotId, () => unknown>([
      [S0, () => `${version}0`],
      [
        S1,
        () => (
          <>
            {version}1({dependency(S1, S0)})
          </>
        ),
      ],
      [
        S2,
        () => (
          <>
            {version}2({dependency(S2, S1)})
          </>
        ),
      ],
      [S3, () => `${version}3`],
      [
        S4,
        () => (
          <>
            {version}4({dependency(S4, S3)})
          </>
        ),
      ],
      [
        S5,
        () => (
          <>
            {version}5({dependency(S5, S2)}|{dependency(S5, S4)})
          </>
        ),
      ],
    ]);
  const oldBodies = bodies("A");
  const newBodies = bodies("B");
  for (const id of SIX) store._$define(id, oldBodies.get(id));

  function App() {
    for (const id of SIX) accessors.set(id, instantiate(store, id));
    return (
      <div>
        {SIX.map((id) => {
          const accessor = accessors.get(id)!;
          return (
            <span data-slot={id}>
              {
                (() => {
                  const value = useLatest ? latest(accessor) : accessor();
                  return value == null ? "" : (value as never);
                }) as never
              }
            </span>
          );
        })}
      </div>
    );
  }

  const { host } = mount(() => <App />);
  flush();
  const cells = () => SIX.map((id) => host.querySelector(`[data-slot="${id}"]`)?.textContent ?? "");
  const oldCells = cells();
  const expected = new Map<SlotId, string>();
  expected.set(S0, "B0");
  expected.set(S1, "B1(B0)");
  expected.set(S2, "A2(B1(B0))");
  expected.set(S3, "B3");
  expected.set(S4, "A4(B3)");
  expected.set(S5, "B5(A2(B1(B0))|A4(B3))");
  return {
    store,
    host,
    accessors,
    oldCells,
    newCells: SIX.map((id) => expected.get(id)!),
    newBodies,
    dependencyAccessors,
    cells,
  };
}

type MountedNestedGraph = {
  store: ClientExecutionContext;
  host: HTMLElement;
  landS3(): PatchTransaction;
};

function mountedNestedGraph(useLatest: boolean, readPendingFirst = false): MountedNestedGraph {
  const store = installClientExecution();
  store._$define(S0, () => "A0");
  store._$define(S3, () => "A3");
  store._$define(S4, () => (
    <span data-slot={S4}>{createComponent(store._$ref(S3) as Component, {})}</span>
  ));

  function App() {
    const zero = instantiate(store, S0);
    const nested = instantiate(store, S4);
    if (readPendingFirst) void isPending(nested);
    return (
      <>
        <span data-slot={S0}>{zero as never}</span>
        <div data-reader={useLatest ? "latest" : "bare"}>
          {(useLatest ? latest(nested) : nested()) as never}
        </div>
      </>
    );
  }

  const { host } = mount(() => <App />);
  flush();
  return {
    store,
    host,
    landS3() {
      const { tx } = begin(store, { write: [S0, S3], add: [], remove: [] });
      tx.land(S3, () => "B3");
      flush();
      return tx;
    },
  };
}

afterEach(() => {
  while (mounted.size > 0) mounted.values().next().value!();
  try {
    currentClient().dispose();
  } catch {
    /* no installed client */
  }
  setClientDiagnosticSink(undefined);
  clearFaults();
  clearSiteTables();
  setSiteModuleUrl(undefined);
  resetErrorHalt();
  flush();
  vi.restoreAllMocks();
});

describe("the native slot registry and patch transaction", () => {
  it("(a) refuses a second live definition with KST_DUPLICATE_SLOT_DEFINITION and preserves the first slot", async () => {
    const store = installClientExecution();
    store._$define(S0, () => <span>first</span>);
    const view = store._$ref(S0);
    const { host } = mount(() => createComponent(view as Component, {}));
    flush();

    expect(() => store._$define(S0, () => <span>second</span>)).toThrow(
      /KST_DUPLICATE_SLOT_DEFINITION/,
    );
    flush();
    expect(host.textContent).toBe("first");

    store._$define(S1, () => "one");
    mount(() => createComponent(store._$ref(S1) as Component, {}));
    flush();
    const raw = slotAccessor(firstNode(store, S0));
    const { tx } = begin(store, { write: [S0, S1], add: [], remove: [] });
    tx.land(S0, {
      default(view: ClientExecutionContext) {
        view._$define(S1, () => "wrong-slot");
      },
    });
    tx.land(S1, () => "one-new");
    await expect(tx.settled).resolves.toEqual({ landed: [S1], failed: [S0] });
    await drainAsync();
    let shape: unknown;
    try {
      raw();
    } catch (error) {
      shape = unwrapStatusError(error);
    }
    expect(shape).toBeInstanceOf(LoaderFailure);
    expect(shape).toMatchObject({ slot: S0, kind: "shape" });
  });

  it("(b) marks the T6 write set and all six dependent cells pending in one flush", () => {
    const graph = sixGraph(false);
    const { tx } = begin(graph.store, { write: T6_WRITE, add: [], remove: [] });

    expect([...tx.pending]).toEqual(T6_WRITE);
    expect(graph.cells()).toEqual(graph.oldCells);
    for (const id of SIX) {
      const ownPending = [...entry(graph.store, id).live].some((node) =>
        isPending(slotAccessor(node)),
      );
      const dependencyPending =
        graph.dependencyAccessors.get(id)?.some((accessor) => isPending(accessor)) ?? false;
      expect(ownPending || dependencyPending, id).toBe(true);
    }
  });

  it("(c) lands 3, 1, 5, 0 without a torn bare read and makes a sync swap beat a stale resolve", async () => {
    const graph = sixGraph(false);
    const { tx } = begin(graph.store, { write: T6_WRITE, add: [], remove: [] });
    const order = [S3, S1, S5, S0] as const;
    for (const id of order) {
      tx.land(id, graph.newBodies.get(id)!);
      flush();
      expect(graph.cells(), id).toEqual(id === S0 ? graph.newCells : graph.oldCells);
    }
    await expect(tx.settled).resolves.toEqual({ landed: order, failed: [] });

    let resolveStale!: (value: number) => void;
    let resolveLive!: (value: number) => void;
    await new Promise<void>((done) => {
      createRoot((dispose) => {
        const stale = new Promise<number>((resolve) => {
          resolveStale = resolve;
        });
        const live = new Promise<number>((resolve) => {
          resolveLive = resolve;
        });
        const staleNode = createSlotNode(() => 0);
        const liveNode = createSlotNode(() => 0);
        const staleRead = slotAccessor(staleNode);
        const liveRead = slotAccessor(liveNode);
        expect(staleRead()).toBe(0);
        expect(liveRead()).toBe(0);

        swapSlotBody(staleNode, () => stale);
        swapSlotBody(liveNode, () => live);
        flush();
        swapSlotBody(staleNode, () => 1);
        flush();
        resolveStale(99);
        resolveLive(2);
        queueMicrotask(() => {
          flush();
          expect(staleRead()).toBe(1);
          expect(liveRead()).toBe(2);
          dispose();
          done();
        });
      });
    });
  });

  it("(d) streams S3 and S4 first under latest() while the other branch stays old", async () => {
    const graph = sixGraph(true);
    const { tx } = begin(graph.store, { write: T6_WRITE, add: [], remove: [] });

    tx.land(S3, graph.newBodies.get(S3)!);
    flush();
    expect(graph.cells().slice(0, 3)).toEqual(graph.oldCells.slice(0, 3));
    expect(graph.cells().slice(3, 5)).toEqual(graph.newCells.slice(3, 5));

    for (const id of [S1, S5, S0] as const) {
      tx.land(id, graph.newBodies.get(id)!);
      flush();
    }
    await expect(tx.settled).resolves.toEqual({
      landed: [S3, S1, S5, S0],
      failed: [],
    });
    expect(graph.cells()).toEqual(graph.newCells);
  });

  it("streams a landed upstream into an already-mounted nested reader under latest()", async () => {
    const graph = mountedNestedGraph(true);
    expect(graph.host.querySelector(`[data-slot="${S4}"]`)?.textContent).toBe("A3");

    const tx = graph.landS3();
    expect(graph.host.querySelector(`[data-slot="${S0}"]`)?.textContent).toBe("A0");
    expect(graph.host.querySelector(`[data-slot="${S4}"]`)?.textContent).toBe("B3");

    tx.land(S0, () => "B0");
    await expect(tx.settled).resolves.toEqual({ landed: [S3, S0], failed: [] });
    flush();
    expect(graph.host.querySelector(`[data-slot="${S0}"]`)?.textContent).toBe("B0");
    expect(graph.host.querySelector(`[data-slot="${S4}"]`)?.textContent).toBe("B3");
  });

  it("streams an isPending()-first nested reader when its next read is latest()", async () => {
    const store = installClientExecution();
    store._$define(S0, () => "A0");
    store._$define(S3, () => "A3");

    function App() {
      const blocker = instantiate(store, S0);
      const nested = instantiate(store, S3);
      return (
        <>
          <span data-slot={S0}>{blocker as never}</span>
          <span data-reader="pending-latest">
            {
              (() => {
                void isPending(nested);
                return latest(nested);
              }) as never
            }
          </span>
        </>
      );
    }

    const { host } = mount(() => <App />);
    flush();
    expect(host.querySelector('[data-reader="pending-latest"]')?.textContent).toBe("A3");

    const { tx } = begin(store, { write: [S0, S3], add: [], remove: [] });
    tx.land(S3, () => "B3");
    flush();
    expect(host.querySelector(`[data-slot="${S0}"]`)?.textContent).toBe("A0");
    expect(host.querySelector('[data-reader="pending-latest"]')?.textContent).toBe("B3");

    tx.land(S0, () => "B0");
    await expect(tx.settled).resolves.toEqual({ landed: [S3, S0], failed: [] });
    flush();
    expect(host.querySelector(`[data-slot="${S0}"]`)?.textContent).toBe("B0");
    expect(host.querySelector('[data-reader="pending-latest"]')?.textContent).toBe("B3");
  });

  it("lets latest and bare readers of one accessor reveal independently", async () => {
    const store = installClientExecution();
    store._$define(S0, () => "A0");
    store._$define(S3, () => "A3");

    function App() {
      const blocker = instantiate(store, S0);
      const shared = instantiate(store, S3);
      return (
        <>
          <span data-slot={S0}>{blocker as never}</span>
          <span data-reader="latest">{(() => latest(shared)) as never}</span>
          <span data-reader="bare">{(() => shared()) as never}</span>
        </>
      );
    }

    const { host } = mount(() => <App />);
    flush();
    expect(host.querySelector('[data-reader="latest"]')?.textContent).toBe("A3");
    expect(host.querySelector('[data-reader="bare"]')?.textContent).toBe("A3");

    const { tx } = begin(store, { write: [S0, S3], add: [], remove: [] });
    tx.land(S3, () => "B3");
    flush();
    expect(host.querySelector('[data-reader="latest"]')?.textContent).toBe("B3");
    expect(host.querySelector('[data-reader="bare"]')?.textContent).toBe("A3");

    tx.land(S0, () => "B0");
    await expect(tx.settled).resolves.toEqual({ landed: [S3, S0], failed: [] });
    flush();
    expect(host.querySelector('[data-reader="latest"]')?.textContent).toBe("B3");
    expect(host.querySelector('[data-reader="bare"]')?.textContent).toBe("B3");
  });

  it("streams a slot instantiated inside latest() when its accessor is read outside", async () => {
    const store = installClientExecution();
    store._$define(S0, () => "A0");
    store._$define(S3, () => "A3");

    function App() {
      const blocker = instantiate(store, S0);
      // The authored form is `latest(() => <S3/>)`. The instance is created under latest(),
      // but ClientRef returns an accessor, so the JSX insert reads it after latest() returned.
      const created = latest(() => instantiate(store, S3));
      return (
        <>
          <span data-slot={S0}>{blocker as never}</span>
          <span data-reader="created-inside">{created as never}</span>
        </>
      );
    }

    const { host } = mount(() => <App />);
    flush();
    expect(host.querySelector('[data-reader="created-inside"]')?.textContent).toBe("A3");

    const { tx } = begin(store, { write: [S0, S3], add: [], remove: [] });
    tx.land(S3, () => "B3");
    flush();
    expect(host.querySelector(`[data-slot="${S0}"]`)?.textContent).toBe("A0");
    expect(host.querySelector('[data-reader="created-inside"]')?.textContent).toBe("B3");

    tx.land(S0, () => "B0");
    await expect(tx.settled).resolves.toEqual({ landed: [S3, S0], failed: [] });
    flush();
    expect(host.querySelector(`[data-slot="${S0}"]`)?.textContent).toBe("B0");
    expect(host.querySelector('[data-reader="created-inside"]')?.textContent).toBe("B3");
  });

  it("holds a bare-created child when another reader reads the parent under latest()", async () => {
    const store = installClientExecution();
    store._$define(S0, () => "A0");
    store._$define(S3, () => "old-child");
    let childReader!: () => unknown;
    store._$define(S4, () => {
      childReader = createComponent(store._$ref(S3) as Component, {}) as () => unknown;
      return <span data-slot={S4}>{childReader as never}</span>;
    });

    let parentReader!: () => unknown;
    function App() {
      const zero = instantiate(store, S0);
      parentReader = instantiate(store, S4) as () => unknown;
      return (
        <>
          <span data-slot={S0}>{zero as never}</span>
          <div data-reader="bare">{parentReader() as never}</div>
        </>
      );
    }

    const { host } = mount(() => <App />);
    flush();
    expect(host.querySelector('[data-reader="bare"]')?.textContent).toBe("old-child");

    const { tx } = begin(store, { write: [S0, S3], add: [], remove: [] });
    tx.land(S3, () => "new-child");
    flush();
    expect(String(childReader())).toBe("old-child");

    // `parentMode` is ONE mutable object shared by every reader of the parent. Reading the
    // parent through latest() from somewhere else must not restyle a child that was created
    // under a bare read - before the posture was snapshotted at creation, this flipped the
    // child to "new-child" against a still-pending S0.
    latest(parentReader);
    flush();
    expect(String(childReader())).toBe("old-child");

    tx.land(S0, () => "B0");
    await expect(tx.settled).resolves.toEqual({ landed: [S3, S0], failed: [] });
    flush();
    expect(String(childReader())).toBe("new-child");
  });

  it("codes a stale slot read as a user fault instead of a bare throw or a silent blank", () => {
    const store = installClientExecution();
    store._$define(S0, () => "A0");
    clearFaults();

    let accessor!: SlotAccessor;
    const dispose = createRoot((disposeRoot) => {
      accessor = instantiate(store, S0);
      return disposeRoot;
    });
    dispose();

    // Was a bare `new Error`, which CLAUDE.md names as an uncoded escape: the authoring model
    // received no code and no repair for a read it can actually fix by rebinding the node.
    expect(() => accessor()).toThrow(ClientExecutionError);
    try {
      accessor();
    } catch (error) {
      const coded = error as ClientExecutionError;
      expect(coded.code).toBe("KST_STALE_SLOT_READ");
      expect(coded.fault).toBe("user");
      expect(coded.repairId).toBe("rebind-node");
      expect(coded.params).toEqual({ slot: S0, reason: "owner-disposed" });
    }
    expect(clientFaults().some((f) => f.slot === S0)).toBe(true);
  });

  it("names the removed CHILD when a nested slot read hits a tombstone", async () => {
    // A nested `_$ref` propagates LoaderFailure through its automatic boundary, so the error
    // travels out of the child and is caught by the container's boundary. What
    // the author must be told is which declaration went away: naming the container sends
    // `rebind-node` at a node that is perfectly fine, and letting the throw reach the global
    // unhandled-error handler instead reports it as KST_UNCAUGHT_REACTIVE_ERROR at the container's slot, pointing
    // at patch-transaction's own tombstone thunk.
    const store = installClientExecution();
    store._$define(S0, () => "child");
    store._$define(S1, () => createComponent(store._$ref(S0) as Component, {}));
    clearFaults();
    type Published = Parameters<NonNullable<Parameters<typeof setClientDiagnosticSink>[0]>>[0];
    const published: Published[] = [];
    setClientDiagnosticSink((diagnostic) => void published.push(diagnostic));

    const { host } = mount(() => createComponent(store._$ref(S1) as Component, {}));
    flush();
    expect(host.textContent).toBe("child");

    const { tx } = begin(store, { write: [], add: [], remove: [S0] });
    await tx.settled;
    flush();

    expect(host.textContent).toBe("");
    expect(published).toEqual([
      {
        code: "KST_STALE_SLOT_READ",
        fault: "user",
        params: { slot: S0, reason: "removed" },
        repairId: "rebind-node",
      },
    ]);
    expect(clientFaults().map((f) => f.slot)).toEqual([S0]);
  });

  it("publishes one KST_STALE_SLOT_READ for one removal, however many readers hit the tombstone", async () => {
    // A stale accessor is read once per reader, and `latest()` evaluates its accessor twice - the
    // optimistic shadow, then the real read - so one removed declaration published the same
    // user-fault repair several times. Measured before the dedupe: two rows for this one reader.
    const store = installClientExecution();
    store._$define(S0, () => "child");
    store._$define(S1, () => createComponent(store._$ref(S0) as Component, {}));
    clearFaults();
    type Published = Parameters<NonNullable<Parameters<typeof setClientDiagnosticSink>[0]>>[0];
    const published: Published[] = [];
    setClientDiagnosticSink((diagnostic) => void published.push(diagnostic));

    const { host } = mount(() => <div>{(() => latest(instantiate(store, S1))) as never}</div>);
    flush();
    expect(host.textContent).toBe("child");

    const { tx } = begin(store, { write: [], add: [], remove: [S0] });
    await tx.settled;
    flush();

    expect(host.textContent).toBe("");
    expect(published).toEqual([
      {
        code: "KST_STALE_SLOT_READ",
        fault: "user",
        params: { slot: S0, reason: "removed" },
        repairId: "rebind-node",
      },
    ]);
  });

  it("keeps an already-mounted bare nested reader held until the patch flips", async () => {
    const graph = mountedNestedGraph(false);
    expect(graph.host.querySelector(`[data-slot="${S4}"]`)?.textContent).toBe("A3");

    const tx = graph.landS3();
    expect(graph.host.querySelector(`[data-slot="${S0}"]`)?.textContent).toBe("A0");
    expect(graph.host.querySelector(`[data-slot="${S4}"]`)?.textContent).toBe("A3");

    tx.land(S0, () => "B0");
    await expect(tx.settled).resolves.toEqual({ landed: [S3, S0], failed: [] });
    flush();
    expect(graph.host.querySelector(`[data-slot="${S0}"]`)?.textContent).toBe("B0");
    expect(graph.host.querySelector(`[data-slot="${S4}"]`)?.textContent).toBe("B3");
  });

  it("keeps an isPending()-first already-mounted nested reader held until the patch flips", async () => {
    const graph = mountedNestedGraph(false, true);
    expect(graph.host.querySelector(`[data-slot="${S4}"]`)?.textContent).toBe("A3");

    const tx = graph.landS3();
    expect(graph.host.querySelector(`[data-slot="${S0}"]`)?.textContent).toBe("A0");
    expect(graph.host.querySelector(`[data-slot="${S4}"]`)?.textContent).toBe("A3");

    tx.land(S0, () => "B0");
    await expect(tx.settled).resolves.toEqual({ landed: [S3, S0], failed: [] });
    flush();
    expect(graph.host.querySelector(`[data-slot="${S0}"]`)?.textContent).toBe("B0");
    expect(graph.host.querySelector(`[data-slot="${S4}"]`)?.textContent).toBe("B3");
  });

  it("(e) isolates a failed origin and its dependents without halting successful siblings", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const graph = sixGraph(false);
    const { tx } = begin(graph.store, { write: T6_WRITE, add: [], remove: [] });
    for (const id of [S3, S1, S5] as const) tx.land(id, graph.newBodies.get(id)!);
    tx.fail(S0, new LoaderFailure(S0, "/m/b3-failed.js", "b3:failed", "fetch"));
    await tx.settled;
    await drainAsync();

    const cells = graph.cells();
    expect([cells[0], cells[1], cells[2], cells[5]]).toEqual(["", "", "", ""]);
    expect([cells[3], cells[4]]).toEqual(graph.newCells.slice(3, 5));
    expect(clientFaults()).toEqual([]);
    expect(errorLog.mock.calls.flat().join(" ")).not.toContain("REACTIVITY_HALTED");
  });

  it("(f) removes S3 and adds S8 in one transaction without leaving S3's effect live", async () => {
    const store = installClientExecution();
    const [tick, setTick] = createSignal(0);
    const [ids, setIds] = createSignal<readonly SlotId[]>([S0, S3]);
    const effects: string[] = [];
    store._$define(S0, () => "0");
    store._$define(S3, () => {
      createEffect(tick, (value) => {
        effects.push(`S3:${value}`);
        return () => effects.push("S3:cleanup");
      });
      return "3";
    });
    function Row(props: { id: SlotId }) {
      const accessor = instantiate(store, props.id);
      return <span data-row={props.id}>{accessor as never}</span>;
    }
    const { host } = mount(() => (
      <For each={ids()} keyed={(id: SlotId) => id}>
        {(id) => <Row id={id()} />}
      </For>
    ));
    flush();
    expect(host.textContent).toBe("03");

    setIds([S0, S8]);
    const { tx } = begin(store, { write: [], remove: [S3], add: [S8] });
    tx.land(S8, () => "8");
    await tx.settled;
    flush();
    expect(host.textContent).toBe("08");
    expect(entry(store, S3).removed).toBe(true);
    const afterRemoval = effects.length;
    setTick(1);
    flush();
    expect(effects).toHaveLength(afterRemoval);
  });

  it("(g) hands authored errors to the enclosing Errored but handles LoaderFailure without double-reporting", async () => {
    const authored = new Error("authored wrapper", {
      cause: new LoaderFailure(S0, "/m/b3-authored-cause.js", "b3:authored", "fetch"),
    });
    const authoredStore = installClientExecution();
    authoredStore._$define(S0, () => {
      throw authored;
    });
    let authoredFallback = 0;
    let authoredCaught: unknown;
    const authoredMount = mount(() => (
      <Errored
        fallback={(error) => {
          authoredFallback += 1;
          authoredCaught = error();
          return <span>authored fallback</span>;
        }}
      >
        {createComponent(authoredStore._$ref(S0) as Component, {})}
      </Errored>
    ));
    flush();
    // An authored error whose cause is a LoaderFailure is still an authored error.
    expect(authoredMount.host.querySelector("[data-component-error]")).toBeNull();
    expect(authoredMount.host.textContent).toBe("authored fallback");
    expect(authoredFallback).toBe(1);
    expect(authoredCaught).toBe(authored);
    expect(clientFaults()).toEqual([{ slot: S0, error: authored }]);
    authoredMount.dispose();
    authoredStore.dispose();

    clearFaults();
    const inner = new Error("inner cause");
    const ordinaryWrapper = new Error("ordinary authored wrapper", { cause: inner });
    const ordinaryStore = installClientExecution();
    ordinaryStore._$define(S0, () => {
      throw ordinaryWrapper;
    });
    let ordinaryCaught: unknown;
    const ordinaryMount = mount(() => (
      <Errored
        fallback={(error) => {
          ordinaryCaught = error();
          return <span>ordinary fallback</span>;
        }}
      >
        {createComponent(ordinaryStore._$ref(S0) as Component, {})}
      </Errored>
    ));
    flush();
    expect(ordinaryMount.host.querySelector("[data-component-error]")).toBeNull();
    expect(ordinaryMount.host.textContent).toBe("ordinary fallback");
    expect(ordinaryCaught).toBe(ordinaryWrapper);
    expect(clientFaults()).toEqual([{ slot: S0, error: ordinaryWrapper }]);
    ordinaryMount.dispose();
    ordinaryStore.dispose();

    clearFaults();
    const loaderStore = installClientExecution();
    loaderStore._$define(S0, () => <span>ready</span>);
    let outerFallback = 0;
    const loaderMount = mount(() => (
      <Errored
        fallback={() => {
          outerFallback += 1;
          return <span>outer fallback</span>;
        }}
      >
        {createComponent(loaderStore._$ref(S0) as Component, {})}
      </Errored>
    ));
    flush();
    clearFaults();
    const failure = new LoaderFailure(S0, "/m/b3-failed.js", "b3:failed", "fetch");
    const { tx } = begin(loaderStore, { write: [S0], add: [], remove: [] });
    tx.fail(S0, failure);
    await tx.settled;
    await drainAsync();
    expect(loaderMount.host.textContent).toBe("");
    expect(outerFallback).toBe(0);
    expect(clientFaults()).toEqual([]);
  });

  it("(h) holds a written reader of an add and reveals both together with no loading fallback", async () => {
    const store = installClientExecution();
    store._$define(S0, () => "old");
    const Added = store._$ref(S8);
    const readAdded = () => {
      const value = Added({});
      return typeof value === "function" ? (value as SlotAccessor)() : value;
    };
    const Main = store._$ref(S0);
    const { host } = mount(() => (
      <Loading fallback={<span data-loading>loading</span>}>
        <span data-main>{createComponent(Main as Component, {})}</span>
      </Loading>
    ));
    flush();

    const { tx } = begin(store, { write: [S0], add: [S8], remove: [] });
    tx.land(S0, () => `new:${String(readAdded())}`);
    flush();
    expect(host.querySelector("[data-main]")?.textContent).toBe("old");
    expect(host.querySelector("[data-loading]")).toBeNull();

    tx.land(S8, () => "eight");
    await tx.settled;
    flush();
    expect(host.querySelector("[data-main]")?.textContent).toBe("new:eight");
    expect(host.querySelector("[data-loading]")).toBeNull();
  });

  it("(i) tombstones a removed accessor and re-adds by writing the same registry entry", async () => {
    const store = installClientExecution();
    store._$define(S3, () => "old-three");
    const { host } = mount(() => createComponent(store._$ref(S3) as Component, {}));
    flush();
    expect(host.textContent).toBe("old-three");
    const before = entry(store, S3);
    const raw = slotAccessor(firstNode(store, S3));

    const removed = begin(store, { write: [], add: [], remove: [S3] }).tx;
    await removed.settled;
    flush();
    let caught: unknown;
    try {
      raw();
    } catch (error) {
      caught = unwrapStatusError(error);
    }
    expect(caught).toBeInstanceOf(LoaderFailure);
    expect(caught).toMatchObject({ slot: S3, kind: "removed" });
    expect(String(caught)).toContain("removed");
    expect(entry(store, S3)).toBe(before);
    expect(before.removed).toBe(true);

    const added = begin(store, { write: [], add: [S3], remove: [] }).tx;
    expect(entry(store, S3)).toBe(before);
    added.land(S3, () => "new-three");
    await added.settled;
    flush();
    expect(entry(store, S3)).toBe(before);
    expect(before.removed).toBe(false);
    expect(raw()).toBe("new-three");
  });

  it("(j) lets latest() and For hold their initialized views while an add is uninitialized", async () => {
    const store = installClientExecution();
    const Added = store._$ref(S8);
    const [showAdd, setShowAdd] = createSignal(false);
    const [rows, setRows] = createSignal<readonly { id: string; add: boolean }[]>([
      { id: "old", add: false },
    ]);

    function Parent() {
      const value = createMemo(() => {
        if (!showAdd()) return "parent-old";
        return latest(() => {
          const added = Added({});
          return typeof added === "function" ? (added as SlotAccessor)() : added;
        });
      });
      return <span data-parent>{value as never}</span>;
    }
    function Row(props: { row: { id: string; add: boolean } }) {
      if (!props.row.add) return <span data-row={props.row.id}>old-row</span>;
      return <span data-row={props.row.id}>{createComponent(Added as Component, {})}</span>;
    }
    const { host } = mount(() => (
      <Loading fallback={<span data-loading>loading</span>}>
        <Parent />
        <For each={rows()} keyed={(row) => row.id}>
          {(row) => <Row row={row()} />}
        </For>
      </Loading>
    ));
    flush();

    setShowAdd(true);
    setRows([
      { id: "old", add: false },
      { id: "new", add: true },
    ]);
    const { tx } = begin(store, { write: [], add: [S8], remove: [] });
    expect(host.querySelector("[data-parent]")?.textContent).toBe("parent-old");
    expect([...host.querySelectorAll("[data-row]")].map((row) => row.textContent)).toEqual([
      "old-row",
    ]);
    expect(host.querySelector("[data-loading]")).toBeNull();

    tx.land(S8, () => "added");
    await tx.settled;
    flush();
    expect(host.querySelector("[data-parent]")?.textContent).toBe("added");
    expect([...host.querySelectorAll("[data-row]")].map((row) => row.textContent)).toEqual([
      "old-row",
      "added",
    ]);
    expect(host.querySelector("[data-loading]")).toBeNull();
  });

  it("(k) swaps every live instance, uses the new body for later instances, and deregisters cleanup", async () => {
    const store = installClientExecution();
    store._$define(S0, (props: { label: string }) => `old:${props.label}`);
    const Ref = store._$ref(S0);
    const a = mount(() => (
      <span>{createComponent(Ref as Component<{ label: string }>, { label: "a" })}</span>
    ));
    const b = mount(() => (
      <span>{createComponent(Ref as Component<{ label: string }>, { label: "b" })}</span>
    ));
    flush();
    expect(entry(store, S0).live.size).toBe(2);
    for (const node of entry(store, S0).live) expect(slotOfNode(node)).toBe(S0);

    const { tx } = begin(store, { write: [S0], add: [], remove: [] });
    tx.land(S0, (props: { label: string }) => `new:${props.label}`);
    await tx.settled;
    flush();
    expect(a.host.textContent).toBe("new:a");
    expect(b.host.textContent).toBe("new:b");

    a.dispose();
    flush();
    expect(entry(store, S0).live.size).toBe(1);
    const c = mount(() => (
      <span>{createComponent(Ref as Component<{ label: string }>, { label: "c" })}</span>
    ));
    flush();
    expect(c.host.textContent).toBe("new:c");
    expect(entry(store, S0).live.size).toBe(2);
  });

  it("refuses an escaped accessor after its owner is disposed without reviving its slot", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const store = installClientExecution();
    let originalRuns = 0;
    let successorRuns = 0;
    store._$define(S0, () => {
      originalRuns += 1;
      return "old";
    });

    let escaped!: SlotAccessor;
    let disposeOwner: () => void = () => undefined;
    createRoot((dispose) => {
      disposeOwner = dispose;
      escaped = instantiate(store, S0);
    });
    expect(originalRuns).toBe(0);
    expect(entry(store, S0).live.size).toBe(0);

    disposeOwner();
    expect(entry(store, S0).live.size).toBe(0);
    expect(() => escaped()).toThrow(/slot accessor owner disposed/);
    expect(originalRuns).toBe(0);
    expect(entry(store, S0).live.size).toBe(0);
    expect(warn).not.toHaveBeenCalled();

    const { tx } = begin(store, { write: [S0], add: [], remove: [] });
    tx.land(S0, () => {
      successorRuns += 1;
      return "new";
    });
    await expect(tx.settled).resolves.toEqual({ landed: [S0], failed: [] });
    flush();
    expect(successorRuns).toBe(0);
  });

  it("preflights every identity transition before slot mutation", () => {
    const store = installClientExecution();
    store._$define(S0, () => "old-zero");
    store._$define(S3, () => "old-three");
    mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();
    const raw = slotAccessor(firstNode(store, S0));

    expect(() =>
      beginPatch({ write: [S0, S8], add: [], remove: [] }, { store, report: () => undefined }),
    ).toThrow(/KST_SLOT_NOT_DEFINED/);
    expect(isPending(raw)).toBe(false);

    expect(() =>
      beginPatch({ write: [], add: [S3], remove: [] }, { store, report: () => undefined }),
    ).toThrow(/KST_DUPLICATE_SLOT_DEFINITION/);

    store._$ref(S1);
    for (const ws of [
      { write: [S1], add: [], remove: [] },
      { write: [], add: [], remove: [S1] },
    ] satisfies PatchWriteSet[]) {
      expect(() => beginPatch(ws, { store, report: () => undefined })).toThrow(
        /KST_SLOT_NOT_DEFINED/,
      );
    }
  });

  it("binds patch registry authority to its ClientExecutionContext instead of the ambient client", async () => {
    const first = installClientExecution();
    first._$define(S0, () => "first-old");
    const { host } = mount(() => createComponent(first._$ref(S0) as Component, {}));
    flush();

    const second = installClientExecution();
    second._$define(S0, () => "second");
    const { tx } = begin(first, { write: [S0], add: [], remove: [] });
    tx.land(S0, () => "first-new");
    await expect(tx.settled).resolves.toEqual({ landed: [S0], failed: [] });
    flush();
    expect(host.textContent).toBe("first-new");
  });
});

describe("prepare/commit/abort patch transaction", () => {
  const predecessorUrl = "/m/predecessor.js";
  const successorUrl = "/m/successor.js";
  const predecessorSite: SiteRecord = {
    id: "predecessor-site",
    nfId: "predecessor-node",
    decl: S0,
    span: [10, 0, 12, 8],
  };
  const successorSite: SiteRecord = {
    id: "successor-site",
    nfId: "successor-node",
    decl: S0,
    span: [20, 0, 22, 8],
  };

  function observedSite(): string {
    return (
      resolveSite(predecessorUrl, 11, 2)?.site ??
      resolveSite(successorUrl, 21, 2)?.site ??
      "missing"
    );
  }

  function registerPredecessorSites(store: ClientExecutionContext): void {
    setSiteModuleUrl(predecessorUrl);
    try {
      store._$sites(S0, { [predecessorSite.id]: predecessorSite });
    } finally {
      setSiteModuleUrl(undefined);
    }
  }

  function landSuccessor(tx: PatchTransaction, body: (props: unknown) => unknown): void {
    setSiteModuleUrl(successorUrl);
    try {
      tx.land(S0, {
        default(client: ClientExecutionContext) {
          client._$sites(S0, { [successorSite.id]: successorSite });
          client._$define(S0, body);
        },
      });
    } finally {
      setSiteModuleUrl(undefined);
    }
  }

  function managedQueryStore(): {
    readonly store: ClientExecutionContext;
    readonly opens: () => number;
    readonly producerDisposals: () => number;
  } {
    let opens = 0;
    let producerDisposals = 0;
    const store = installClientExecution(undefined, {
      ...PATCH_EXECUTION,
      facet: {
        open: (request, sink) => {
          opens += 1;
          sink.publish({
            type: "snapshot",
            generation: request.generation,
            authority: "server-committed",
            completeness: "complete",
            value: "checked",
          });
          return {
            dispose: () => {
              producerDisposals += 1;
            },
          };
        },
      },
    });
    return {
      store,
      opens: () => opens,
      producerDisposals: () => producerDisposals,
    };
  }

  function managedQueryBody(
    store: ClientExecutionContext,
    owner: SlotId = S0,
    occurrence = "query-patch-use",
  ): () => unknown {
    return () => {
      const read = openPatchQuery(store, owner, occurrence);
      return <span data-slot={owner}>{read()}</span>;
    };
  }

  // BUGS #6453: a successor that re-runs a reader of a failed managed read reattaches to the same
  // failure the predecessor shows. It reaches the app's `Errored`, or the component's boundary, as
  // before, and the reveal commits, whether the successor reads it in an expression or its body.
  it.each([
    { where: "around", read: "expression" },
    { where: "none", read: "expression" },
    { where: "around", read: "body" },
    { where: "none", read: "body" },
  ] as const)(
    "commits a reveal whose successor re-reads a failed managed read (Errored $where, $read)",
    async ({ where, read: at }) => {
      const reported: string[] = [];
      setClientDiagnosticSink((d) => reported.push(`${d.code}:${String(d.params.slot)}`));
      const store = installClientExecution(undefined, {
        ...PATCH_EXECUTION,
        facet: {
          open: (request, sink) => {
            queueMicrotask(() =>
              sink.publish({
                type: "failure",
                generation: request.generation,
                failure: producerFault({
                  phase: "producer",
                  causeCode: "KST_QUERY_HOST_AUTHORITY_FAILED",
                  causeFault: "system",
                }),
              }),
            );
            return { dispose: () => undefined };
          },
        },
      });
      const reader =
        (label: string, body = false) =>
        () => {
          const read = openPatchQuery(store);
          const value = createMemo(() => read());
          if (body) {
            const v = value();
            return (
              <span>
                {label}:{v}
              </span>
            );
          }
          return (
            <span>
              {label}:{value()}
            </span>
          );
        };
      store._$define(S0, reader("one"));
      store._$define(S1, () =>
        where === "around" ? (
          <Errored fallback={<p id="caught">caught</p>}>
            {createComponent(store._$ref(S0) as Component, {})}
          </Errored>
        ) : (
          <div>{createComponent(store._$ref(S0) as Component, {})}</div>
        ),
      );
      const { host } = mount(() => createComponent(store._$ref(S1) as Component, {}));
      flush();
      await drainAsync();
      const shown = host.innerHTML;
      expect(shown).toContain(where === "around" ? 'id="caught"' : `data-component-error="${S0}"`);
      expect(reported).toEqual([`KST_QUERY_PRODUCER_INVARIANT_BROKEN:${S0}`]);

      const tx = beginPatch(
        { write: [S0], add: [], remove: [] },
        { store, report: () => undefined, mode: "prepare" },
      );
      tx.land(S0, reader("two", at === "body"));
      await expect(tx.settled).resolves.toEqual({ landed: [S0], failed: [] });
      tx.commit();
      flush();
      await drainAsync();
      expect(host.innerHTML).toBe(shown);
      // The successor's read publishes its failure again, and nothing else is reported.
      expect(reported).toEqual([
        `KST_QUERY_PRODUCER_INVARIANT_BROKEN:${S0}`,
        `KST_QUERY_PRODUCER_INVARIANT_BROKEN:${S0}`,
      ]);
      expect(anySlotFailing()).toBe(true);
    },
  );

  it("leaves last-good DOM unchanged until commit", async () => {
    const store = installClientExecution();
    store._$define(S0, () => <span data-slot={S0}>last-good</span>);
    const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();
    expect(host.textContent).toBe("last-good");

    const tx = beginPatch(
      { write: [S0], add: [], remove: [] },
      { store, report: () => undefined, mode: "prepare" },
    );
    tx.land(S0, () => <span data-slot={S0}>successor</span>);
    await expect(tx.settled).resolves.toEqual({ landed: [S0], failed: [] });
    flush();
    expect(host.textContent).toBe("last-good");

    tx.commit();
    flush();
    expect(host.textContent).toBe("successor");
  });

  it("reveals successor site metadata and body atomically with one successor run", async () => {
    const store = installClientExecution();
    const predecessorObservations: string[] = [];
    const successorObservations: string[] = [];
    registerPredecessorSites(store);
    store._$define(S0, () => {
      predecessorObservations.push(observedSite());
      return "last-good";
    });
    const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();

    const tx = beginPatch(
      { write: [S0], add: [], remove: [] },
      { store, report: () => undefined, mode: "prepare" },
    );
    landSuccessor(tx, () => {
      successorObservations.push(observedSite());
      return "successor";
    });
    await tx.settled;

    tx.commit();
    flush();

    expect(host.textContent).toBe("successor");
    expect(predecessorObservations).toEqual(["predecessor-site"]);
    expect(successorObservations).toEqual(["successor-site"]);
  });

  it("restores predecessor site metadata and body after a successor reveal throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const store = installClientExecution();
    const predecessorObservations: string[] = [];
    const successorObservations: string[] = [];
    registerPredecessorSites(store);
    store._$define(S0, (props: { mount: string }) => {
      predecessorObservations.push(`${props.mount}:${observedSite()}`);
      return `last-good:${props.mount}`;
    });
    const first = mount(() =>
      createComponent(store._$ref(S0) as Component<{ mount: string }>, { mount: "first" }),
    );
    const second = mount(() =>
      createComponent(store._$ref(S0) as Component<{ mount: string }>, { mount: "second" }),
    );
    flush();

    const tx = beginPatch(
      { write: [S0], add: [], remove: [] },
      { store, report: () => undefined, mode: "prepare" },
    );
    landSuccessor(tx, (props) => {
      const mount = (props as { mount: string }).mount;
      successorObservations.push(`${mount}:${observedSite()}`);
      throw new Error("successor-site-reveal-boom");
    });
    await tx.settled;

    expect(() => tx.commit()).toThrow(
      expect.objectContaining({ code: KST_ACTIVATION_TRANSACTION_FAILED }),
    );
    flush();

    expect(first.host.textContent).toBe("last-good:first");
    expect(second.host.textContent).toBe("last-good:second");
    expect(predecessorObservations).toHaveLength(6);
    expect(predecessorObservations.every((row) => row.endsWith(":predecessor-site"))).toBe(true);
    expect(successorObservations).toEqual(["first:successor-site"]);
    expect(resolveSite(predecessorUrl, 11, 2)?.record).toBe(predecessorSite);
    expect(resolveSite(successorUrl, 21, 2)).toBeUndefined();
  });

  // A client graph can move before `commit`: an interpreted Router that gains a page matching the
  // open URL renders the page's added slot then (a file page written while the browser sits on its
  // URL). The reserved placeholder makes that read wait; unreserved, the read is KST_SLOT_NOT_DEFINED.
  it.each([
    { reserve: false, expected: { faults: ["KST_SLOT_NOT_DEFINED"], text: "not found" } },
    { reserve: true, expected: { faults: [], text: "page" } },
  ])("an added slot rendered before commit (reserved: $reserve)", async ({ reserve, expected }) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const store = installClientExecution();
    const [matched, setMatched] = createSignal(false);
    const Page = store._$ref(S8);
    store._$define(S0, () => (
      <span data-slot={S0}>{matched() ? createComponent(Page as Component, {}) : "not found"}</span>
    ));
    const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();
    const tx = beginPatch(
      { write: [], add: [S8], remove: [] },
      { store, report: () => undefined, mode: "prepare" },
    );
    tx.land(S8, () => <b data-slot={S8}>page</b>);
    await tx.settled;
    if (reserve) tx.reserveAdded();
    setMatched(true);
    try {
      flush();
    } catch {
      // The unreserved read throws out of the flush.
    }
    const faults = clientFaults().map((fault) => (fault.error as ClientExecutionError).code);
    tx.commit();
    flush();
    expect({ faults, text: host.textContent }).toEqual(expected);
  });

  // A Router's route level of a removed component can sit in a view no written slot owns: a
  // replaced interpreted instance keeps its views, and their Routers' levels, until the reveal's
  // caller commits. Swapped to its tombstone in phase 1, the level failed the reveal (KST_ACTIVATION_TRANSACTION_FAILED).
  describe("a removed slot's route level", () => {
    const Home: SlotId = "app/main.tsx#Home";
    function mountRouteLevel(store: ClientExecutionContext, log: string[] = []) {
      store._$define(Home, () => {
        log.push("body");
        createEffect(
          () => undefined,
          () => {
            log.push("effect");
            return () => log.push("cleanup");
          },
        );
        return <b data-slot={Home}>home</b>;
      });
      // S1 renders the level, as an interpreted view renders a Router; no patch writes it.
      store._$define(S1, () =>
        createComponent(
          store._$clientStore!.fileRouteComponent!(Home, ["table", "/"], []) as never,
          {
            params: {},
          },
        ),
      );
      return mount(() => createComponent(store._$ref(S1) as Component, {}));
    }
    /** `committed` runs right after the commit, as the reveal's caller commits its client graph. */
    async function removeHome(store: ClientExecutionContext, committed?: () => void) {
      const tx = beginPatch(
        { write: [], add: [], remove: [Home] },
        { store, report: () => undefined, mode: "prepare" },
      );
      await tx.settled;
      tx.commit();
      committed?.();
      flush();
    }

    it("does not fail or re-run during the reveal; released at commit, it never reads its tombstone", async () => {
      const store = installClientExecution();
      const log: string[] = [];
      const view = mountRouteLevel(store, log);
      flush();
      expect(view.host.textContent).toBe("home");
      log.push("mounted");
      // A re-run would mount the removed component again from fresh state (an autosave effect
      // would write it back) while its view is still live.
      await removeHome(store, () => {
        log.push("committed");
        view.dispose();
      });
      await drainAsync();
      expect(log).toEqual(["body", "effect", "mounted", "committed", "cleanup"]);
      expect(clientFaults()).toEqual([]);
    });

    it("still live after the commit, reads its tombstone", async () => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const store = installClientExecution();
      const view = mountRouteLevel(store);
      flush();
      await removeHome(store);
      await drainAsync();
      expect(clientFaults().map((fault) => (fault.error as ClientExecutionError).code)).toContain(
        "KST_STALE_SLOT_READ",
      );
      expect(view.host.textContent).toBe("");
    });
  });

  it("abort after reserving an added slot leaves it absent, and a later patch adds it", async () => {
    const store = installClientExecution();
    const tx = beginPatch(
      { write: [], add: [S8], remove: [] },
      { store, report: () => undefined, mode: "prepare" },
    );
    const Added = store._$ref(S8);
    tx.reserveAdded();
    expect(registryRuntime.registryForStore(store).has(S8)).toBe(true);
    // A reader of the reservation waits on it, then ends coded at the abort.
    let read!: SlotAccessor;
    createRoot(() => {
      read = Added({}) as SlotAccessor;
    });
    expect(() => read()).toThrow();
    tx.abort();
    expect(registryRuntime.registryForStore(store).has(S8)).toBe(false);
    await drainAsync();
    let ended: unknown;
    try {
      read();
    } catch (error) {
      ended = unwrapStatusError(error);
    }
    expect(ended).toMatchObject({ code: "KST_SLOT_NOT_DEFINED" });
    const { tx: again } = begin(store, { write: [], add: [S8], remove: [] });
    again.land(S8, () => "eight");
    await expect(again.settled).resolves.toEqual({ landed: [S8], failed: [] });
  });

  it("abort retains exact last-good and ignores a later commit", async () => {
    const store = installClientExecution();
    store._$define(S0, () => <span data-slot={S0}>last-good</span>);
    const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();

    const tx = beginPatch(
      { write: [S0], add: [], remove: [] },
      { store, report: () => undefined, mode: "prepare" },
    );
    tx.land(S0, () => <span data-slot={S0}>successor</span>);
    await tx.settled;
    tx.abort();
    flush();
    expect(host.textContent).toBe("last-good");
    tx.commit();
    flush();
    expect(host.textContent).toBe("last-good");
  });

  it("incomplete prepare commit restores last-good and raises KST_ACTIVATION_TRANSACTION_FAILED", async () => {
    const store = installClientExecution();
    store._$define(S0, () => <span data-slot={S0}>last-good</span>);
    store._$define(S1, () => <span data-slot={S1}>keep-s1</span>);
    const { host } = mount(() => (
      <>
        {createComponent(store._$ref(S0) as Component, {})}
        {createComponent(store._$ref(S1) as Component, {})}
      </>
    ));
    flush();
    const tx = beginPatch(
      { write: [S0, S1], add: [], remove: [] },
      { store, report: () => undefined, mode: "prepare" },
    );
    tx.land(S0, () => <span data-slot={S0}>successor</span>);
    flush();
    expect(host.textContent).toBe("last-goodkeep-s1");

    let thrown: unknown;
    try {
      tx.commit();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ClientExecutionError);
    expect((thrown as ClientExecutionError).code).toBe(KST_ACTIVATION_TRANSACTION_FAILED);
    flush();
    expect(host.textContent).toBe("last-goodkeep-s1");
  });

  // A body throw reaches the reveal's body wrapper; an expression or effect throw reaches the
  // component boundary, which records it for the reveal instead of containing it or handing it to
  // an authored Errored. Either way the reveal fails and rolls back, with or without an authored
  // Errored, and nothing halts ([HUMAN] 2026-10-21).
  it.each(
    [false, true].flatMap((authored) =>
      ["body", "expression", "effect", "system fault"].map((kind) => ({ authored, kind })),
    ),
  )(
    "successor $kind throw during reveal restores last-good and raises KST_ACTIVATION_TRANSACTION_FAILED (authored Errored=$authored)",
    async ({ authored, kind }) => {
      const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const store = installClientExecution();
      const [label, setLabel] = createSignal("last-good");
      store._$define(S0, () => <span data-slot={S0}>{label()}</span>);
      let authoredFallback = 0;
      const { host } = mount(() =>
        authored ? (
          <Errored
            fallback={() => {
              authoredFallback += 1;
              return "authored fallback";
            }}
          >
            {createComponent(store._$ref(S0) as Component, {})}
          </Errored>
        ) : (
          createComponent(store._$ref(S0) as Component, {})
        ),
      );
      flush();
      const node = firstNode(store, S0);
      const tx = beginPatch(
        { write: [S0], add: [], remove: [] },
        { store, report: () => undefined, mode: "prepare" },
      );
      tx.land(S0, () => {
        if (kind === "body") throw new Error("successor-body-boom");
        if (kind === "effect")
          createEffect(
            () => 1,
            () => {
              throw new Error("successor-effect-boom");
            },
          );
        if (kind === "system fault") {
          return (
            <span>
              {(() => {
                throw new ClientExecutionError(
                  "KST_SLOT_NOT_DEFINED",
                  "successor-system-fault",
                  "system",
                  {
                    slot: "missing",
                  },
                );
              })()}
            </span>
          );
        }
        return (
          <span>
            {kind === "expression"
              ? (() => {
                  throw new Error("successor-expression-boom");
                })()
              : "successor"}
          </span>
        );
      });
      await tx.settled;
      flush();
      expect(host.textContent).toBe("last-good");

      let thrown: unknown;
      try {
        tx.commit();
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(ClientExecutionError);
      // A coded failure is the reveal's error as it is; any other is KST_ACTIVATION_TRANSACTION_FAILED `apply`.
      if (kind === "system fault") {
        expect((thrown as ClientExecutionError).code).toBe("KST_SLOT_NOT_DEFINED");
      } else {
        expect((thrown as ClientExecutionError).code).toBe(KST_ACTIVATION_TRANSACTION_FAILED);
        expect((thrown as ClientExecutionError).params.phase).toBe("apply");
      }
      expect(host.textContent).toBe("last-good");
      expect(firstNode(store, S0)).toBe(node);
      expect(errorLog.mock.calls.flat().join(" ")).not.toContain("REACTIVITY_HALTED");

      setLabel("still-live");
      flush();
      expect(host.textContent).toBe("still-live");
      expect(authoredFallback).toBe(0);
    },
  );

  // The successor's expression fails the reveal, and the restored last good fails too: a component
  // boundary records that rollback failure instead of throwing it, and the rollback is torn.
  it.each([false, true])(
    "a last-good render failure during the reveal's rollback is KST_ACTIVATION_TRANSACTION_FAILED phase rollback (authored Errored=%s)",
    async (authored) => {
      const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const store = installClientExecution();
      const [broken, setBroken] = createSignal(false);
      store._$define(S0, () => (
        <span>
          {broken()
            ? (() => {
                throw new Error("last-good-boom");
              })()
            : "last-good"}
        </span>
      ));
      let authoredFallback = 0;
      const { host } = mount(() =>
        authored ? (
          <Errored
            fallback={() => {
              authoredFallback += 1;
              return "authored fallback";
            }}
          >
            {createComponent(store._$ref(S0) as Component, {})}
          </Errored>
        ) : (
          createComponent(store._$ref(S0) as Component, {})
        ),
      );
      flush();
      expect(host.textContent).toBe("last-good");
      const tx = beginPatch(
        { write: [S0], add: [], remove: [] },
        { store, report: () => undefined, mode: "prepare" },
      );
      tx.land(S0, () => (
        <span>
          {(() => {
            throw new Error("successor-expression-boom");
          })()}
        </span>
      ));
      await tx.settled;
      flush();
      setBroken(true);
      let thrown: unknown;
      try {
        tx.commit();
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(ClientExecutionError);
      expect((thrown as ClientExecutionError).code).toBe(KST_ACTIVATION_TRANSACTION_FAILED);
      expect((thrown as ClientExecutionError).params.phase).toBe("rollback");
      expect(authoredFallback).toBe(0);
      expect(errorLog.mock.calls.flat().join(" ")).not.toContain("REACTIVITY_HALTED");
    },
  );

  it("two-slot write restores both slots when the second body's flush throws", async () => {
    const store = installClientExecution();
    store._$define(S0, () => <span data-slot={S0}>good-0</span>);
    store._$define(S1, () => <span data-slot={S1}>good-1</span>);
    const { host } = mount(() => (
      <>
        {createComponent(store._$ref(S0) as Component, {})}
        {createComponent(store._$ref(S1) as Component, {})}
      </>
    ));
    flush();
    expect(host.textContent).toBe("good-0good-1");

    const tx = beginPatch(
      { write: [S0, S1], add: [], remove: [] },
      { store, report: () => undefined, mode: "prepare" },
    );
    tx.land(S0, () => <span data-slot={S0}>next-0</span>);
    tx.land(S1, () => {
      throw new Error("second-body-boom");
    });
    await tx.settled;

    let thrown: unknown;
    try {
      tx.commit();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ClientExecutionError);
    expect((thrown as ClientExecutionError).code).toBe(KST_ACTIVATION_TRANSACTION_FAILED);
    expect(host.textContent).toBe("good-0good-1");
  });

  it("retains a checked query across a successful structural replacement", async () => {
    const query = managedQueryStore();
    query.store._$define(S0, managedQueryBody(query.store));
    const mountedQuery = mount(() => createComponent(query.store._$ref(S0) as Component, {}));
    flush();
    expect(mountedQuery.host.textContent).toBe("checked");
    expect(query.opens()).toBe(1);

    const tx = beginPatch(
      { write: [S0], add: [], remove: [] },
      { store: query.store, report: () => undefined, mode: "prepare" },
    );
    tx.land(S0, managedQueryBody(query.store));
    await tx.settled;
    tx.commit();
    flush();

    expect(mountedQuery.host.textContent).toBe("checked");
    expect(query.opens()).toBe(1);
    expect(query.producerDisposals()).toBe(0);
    mountedQuery.dispose();
    flush();
    expect(query.producerDisposals()).toBe(1);
  });

  it("retains a checked predecessor query when a later slot throws during reveal", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const query = managedQueryStore();
    query.store._$define(S0, managedQueryBody(query.store));
    query.store._$define(S1, () => <span data-slot={S1}>good-1</span>);
    const rendered = mount(() => (
      <>
        {createComponent(query.store._$ref(S0) as Component, {})}
        {createComponent(query.store._$ref(S1) as Component, {})}
      </>
    ));
    flush();
    expect(rendered.host.textContent).toBe("checkedgood-1");
    expect(query.opens()).toBe(1);

    const tx = beginPatch(
      { write: [S0, S1], add: [], remove: [] },
      { store: query.store, report: () => undefined, mode: "prepare" },
    );
    tx.land(S0, managedQueryBody(query.store));
    tx.land(S1, () => {
      throw new Error("later-query-reveal-boom");
    });
    await tx.settled;
    expect(() => tx.commit()).toThrow(
      expect.objectContaining({ code: KST_ACTIVATION_TRANSACTION_FAILED }),
    );
    flush();

    expect(rendered.host.textContent).toBe("checkedgood-1");
    expect(query.opens()).toBe(1);
    expect(query.producerDisposals()).toBe(0);
    expect(errorLog.mock.calls.flat().join(" ")).not.toContain("REACTIVITY_HALTED");
    rendered.dispose();
    flush();
    expect(query.producerDisposals()).toBe(1);
  });

  it("retains one checked query producer across a live partial failure", async () => {
    const query = managedQueryStore();
    query.store._$define(S0, managedQueryBody(query.store));
    query.store._$define(S1, () => <span data-slot={S1}>good-1</span>);
    const rendered = mount(() => (
      <>
        {createComponent(query.store._$ref(S0) as Component, {})}
        {createComponent(query.store._$ref(S1) as Component, {})}
      </>
    ));
    flush();
    expect(rendered.host.textContent).toBe("checkedgood-1");

    const tx = beginPatch(
      { write: [S0, S1], add: [], remove: [] },
      { store: query.store, report: () => undefined },
    );
    tx.land(S0, managedQueryBody(query.store));
    tx.fail(S1, new LoaderFailure(S1, "/m/failed.js", "b3:failed", "fetch"));
    await expect(tx.settled).resolves.toEqual({ landed: [S0], failed: [S1] });
    flush();

    expect(rendered.host.textContent).toBe("checked");
    expect(query.opens()).toBe(1);
    expect(query.producerDisposals()).toBe(0);
    rendered.dispose();
    flush();
    expect(query.producerDisposals()).toBe(1);
  });

  it("disposes an unrelated query immediately while a live patch stays pending", async () => {
    const query = managedQueryStore();
    query.store._$define(S0, () => <span>old-0</span>);
    query.store._$define(S2, managedQueryBody(query.store, S2, "unrelated-query-use"));
    const rendered = mount(() => createComponent(query.store._$ref(S2) as Component, {}));
    flush();
    expect(rendered.host.textContent).toBe("checked");

    const tx = beginPatch(
      { write: [S0], add: [], remove: [] },
      { store: query.store, report: () => undefined },
    );
    expect(tx.pending.has(S0)).toBe(true);
    rendered.dispose();
    flush();
    expect(query.producerDisposals()).toBe(1);

    tx.land(S0, () => <span>next-0</span>);
    await expect(tx.settled).resolves.toEqual({ landed: [S0], failed: [] });
  });

  it("failed reveal does not sweep child owners", async () => {
    const store = installClientExecution();
    store._$define(S0, () => <span data-slot={S0}>last-good</span>);
    mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();
    const reports: Array<{ code: string; params: ClientDiagnosticParams }> = [];
    const tx = beginPatch(
      { write: [S0], add: [], remove: [] },
      { store, report: (d) => reports.push(d), mode: "prepare" },
    );
    tx.land(S0, () => {
      throw new Error("no-sweep-boom");
    });
    await tx.settled;
    try {
      tx.commit();
    } catch {
      /* KST_ACTIVATION_TRANSACTION_FAILED */
    }
    expect(document.body.textContent).toContain("last-good");
  });

  it("rollback drain throw is KST_ACTIVATION_TRANSACTION_FAILED phase rollback", async () => {
    const store = installClientExecution();
    let runs = 0;
    store._$define(S0, () => {
      runs += 1;
      if (runs > 1) throw new Error("predecessor-drain-boom");
      return <span data-slot={S0}>last-good</span>;
    });
    const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();
    expect(host.textContent).toBe("last-good");

    const tx = beginPatch(
      { write: [S0], add: [], remove: [] },
      { store, report: () => undefined, mode: "prepare" },
    );
    tx.land(S0, () => {
      throw new Error("successor-body-boom");
    });
    await tx.settled;

    let thrown: unknown;
    try {
      tx.commit();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ClientExecutionError);
    expect((thrown as ClientExecutionError).code).toBe(KST_ACTIVATION_TRANSACTION_FAILED);
    expect((thrown as ClientExecutionError).params.phase).toBe("rollback");
  });

  it("fail during prepare does not mutate last-good", async () => {
    const store = installClientExecution();
    store._$define(S0, () => <span data-slot={S0}>last-good</span>);
    const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();
    const node = firstNode(store, S0);

    const tx = beginPatch(
      { write: [S0], add: [], remove: [] },
      { store, report: () => undefined, mode: "prepare" },
    );
    tx.fail(S0, new LoaderFailure(S0, "/m/b3-failed.js", "b3:failed", "fetch"));
    await expect(tx.settled).resolves.toEqual({ landed: [], failed: [S0] });
    flush();
    expect(host.textContent).toBe("last-good");

    let thrown: unknown;
    try {
      tx.commit();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ClientExecutionError);
    expect((thrown as ClientExecutionError).code).toBe(KST_ACTIVATION_TRANSACTION_FAILED);
    expect((thrown as ClientExecutionError).params.phase).toBe("apply");
    flush();
    expect(host.textContent).toBe("last-good");
    expect(firstNode(store, S0)).toBe(node);
  });

  it("partial two-slot prepare then commit keeps both predecessor slots", async () => {
    const store = installClientExecution();
    store._$define(S0, () => <span data-slot={S0}>good-0</span>);
    store._$define(S1, () => <span data-slot={S1}>good-1</span>);
    const { host } = mount(() => (
      <>
        {createComponent(store._$ref(S0) as Component, {})}
        {createComponent(store._$ref(S1) as Component, {})}
      </>
    ));
    flush();
    const node0 = firstNode(store, S0);
    const node1 = firstNode(store, S1);

    const tx = beginPatch(
      { write: [S0, S1], add: [], remove: [] },
      { store, report: () => undefined, mode: "prepare" },
    );
    tx.land(S0, () => <span data-slot={S0}>next-0</span>);
    tx.fail(S1, new LoaderFailure(S1, "/m/b3-failed.js", "b3:failed", "fetch"));
    await expect(tx.settled).resolves.toEqual({ landed: [S0], failed: [S1] });
    flush();
    expect(host.textContent).toBe("good-0good-1");

    let thrown: unknown;
    try {
      tx.commit();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ClientExecutionError);
    expect((thrown as ClientExecutionError).code).toBe(KST_ACTIVATION_TRANSACTION_FAILED);
    flush();
    expect(host.textContent).toBe("good-0good-1");
    expect(firstNode(store, S0)).toBe(node0);
    expect(firstNode(store, S1)).toBe(node1);
  });
});

describe("patch escape regressions", () => {
  const hash = (digit: string): string => `b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
  const IMAGE_A = asReleaseImageId(hash("6"));
  const IMAGE_B = asReleaseImageId(hash("7"));
  const LIBRARY_HASH = hash("a");
  const PROJECT_ID = `npr2_b3:${"9".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;

  function manifest(over: Partial<PatchManifest> = {}): PatchManifest {
    const sourceTarget = certifiedSourceTargetV1({
      revision: 1,
      head: { sessionId: "test", walEpoch: "epoch", seq: 1, projectId: PROJECT_ID },
      acceptedRevisionId: `apr2_b3:${"8".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      acceptedTransitionId: `apt3_b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      correspondenceId: `pci1_b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      rosterId: `b3:${"6".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    });
    return admitPatchManifest({
      imageId: IMAGE_B,
      compilerExecutionId: IMAGE_B,
      projectId: PROJECT_ID,
      library: [{ url: clientModuleUrl(LIBRARY_HASH), hash: LIBRARY_HASH }],
      cold: { url: clientModuleUrl(hash("f")), hash: hash("f") },
      entry: S0,
      ecosystemTouched: [],
      predecessorImageId: IMAGE_A,
      deltas: [],
      removed: [],
      sourceTarget,
      applicationPlan: currentClientApplicationPlanV1({
        revision: 1,
        sourceTarget,
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        bindings: [],
        renames: [],
        disposals: [],
      }),
      signalPlan: emptyRuntimeSignalPlanV1(sourceTarget, IMAGE_B, IMAGE_A),
      ...over,
    });
  }

  function loader(
    over: {
      beginPatch?: typeof beginPatch;
    } = {},
  ) {
    installClientExecution();
    const reports: Array<{ code: string; params: ClientDiagnosticParams }> = [];
    const patchLoader = createPatchLoader({
      initialImageId: IMAGE_A,
      libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== LIBRARY_HASH,
      moduleBroker: Object.freeze({
        importServed: async () => {
          throw new Error("unexpected import");
        },
      }),
      report: (diagnostic) => reports.push(diagnostic),
      installErrorHandler: () => ({ uninstall: () => undefined }),
      ...over,
    });
    return { patchLoader, reports };
  }

  it("treats a repeated removal of an existing tombstone as an idempotent no-op", async () => {
    const store = installClientExecution();
    store._$define(S0, () => "old-zero");
    store._$define(S3, () => "old-three");

    const first = beginPatch(
      { write: [S0], add: [], remove: [S3] },
      { store, report: () => undefined },
    );
    first.fail(S0, new LoaderFailure(S0, "/m/b3-failed.js", "b3:failed", "fetch"));
    await expect(first.settled).resolves.toEqual({ landed: [], failed: [S0] });

    let retry: PatchTransaction | undefined;
    expect(() => {
      retry = beginPatch(
        { write: [S0], add: [], remove: [S3] },
        { store, report: () => undefined },
      );
    }).not.toThrow();
    retry!.land(S0, () => "repaired-zero");
    await expect(retry!.settled).resolves.toEqual({ landed: [S0], failed: [] });
    expect(entry(store, S3).removed).toBe(true);
  });

  it("reports a beginPatch diagnostic instead of rejecting applyPatch", async () => {
    const failure = new ClientExecutionError(
      "KST_SLOT_NOT_DEFINED",
      `patch names a missing slot: ${S3}`,
      "system",
      { slot: S3 },
    );
    const begin = (() => {
      throw failure;
    }) as typeof beginPatch;
    const { patchLoader, reports } = loader({ beginPatch: begin });

    // The attribution pair travels with the diagnostic now, so it is pinned
    // here too: a republished ClientExecutionError keeps its own fault axis.
    const refusal = {
      code: "KST_SLOT_NOT_DEFINED",
      fault: "system",
      repairId: "report-system-fault",
      params: { slot: S3 },
    };
    await expect(patchLoader.applyPatch(manifest())).resolves.toEqual({
      landed: [],
      failed: [refusal],
    });
    expect(reports).toEqual([refusal]);
  });
});

describe("KST_ACTIVATION_TRANSACTION_FAILED structural transaction failure", () => {
  it("does not convert a preflight refusal into KST_ACTIVATION_TRANSACTION_FAILED", () => {
    const store = installClientExecution();
    store._$define(S0, () => "last-good");
    const reports: Array<{ code: string }> = [];
    let thrown: unknown;
    try {
      beginPatch(
        { write: [S1], add: [], remove: [] },
        {
          store,
          projectId: "todo",
          report: (diagnostic) => reports.push(diagnostic),
        },
      );
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(ClientExecutionError);
    const error = thrown as ClientExecutionError;
    expect(error.code).toBe("KST_SLOT_NOT_DEFINED");
    expect(error.code).not.toBe(KST_ACTIVATION_TRANSACTION_FAILED);
    expect(reports.filter((row) => row.code === KST_ACTIVATION_TRANSACTION_FAILED)).toEqual([]);
  });

  it("omitted report is a compile refusal at the beginPatch function signature", () => {
    type Opts = Parameters<typeof beginPatch>[1];
    type MissingReport = Omit<Opts, "report">;
    type AcceptsOmitted = MissingReport extends Opts ? true : false;
    const accepts: AcceptsOmitted = false;
    expect(accepts).toBe(false);
  });

  it("refuses a non-disposal host collision with KST_SITE_IDENTITY_CORRESPONDENCE_INVALID before mutation", () => {
    const store = installClientExecution();
    const site = (id: string): SiteRecord => ({
      id,
      nfId: `n-${id}`,
      decl: S0,
      span: [1, 0, 1, 1],
    });
    const at = (id: string) => store._$at((() => id) as Component, site(id), "site") as Component;
    store._$define(S0, () => (
      <>
        <span data-site="s1">{createComponent(at("s1"), {})}</span>
        <span data-site="s2">{createComponent(at("s2"), {})}</span>
      </>
    ));
    const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();
    expect(host.textContent).toBe("s1s2");

    const applicationPlan = {
      renames: [
        {
          from: [{ kind: "site" as const, site: "s2" }],
          to: [{ kind: "site" as const, site: "s1" }],
          declarationSlot: S0,
        },
      ],
      disposals: [],
    };
    let thrown: unknown;
    try {
      beginPatch(
        { write: [S0], add: [], remove: [] },
        { store, applicationPlan, report: () => undefined },
      );
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ClientExecutionError);
    expect((thrown as ClientExecutionError).code).toBe(KST_SITE_IDENTITY_CORRESPONDENCE_INVALID);
    expect((thrown as ClientExecutionError).params.reason).toBe("site-rename-collision");
    expect(host.textContent).toBe("s1s2");
  });
});

describe("the failing slot set", () => {
  it("holds a slot from a throw until its body next runs clean", () => {
    clearFaults();
    let throws = true;
    const body = wrapBody("a.tsx#A", () => {
      if (throws) throw new Error("boom");
      return 1;
    }) as (props: unknown) => unknown;

    expect(() => body({})).toThrow("boom");
    expect(anySlotFailing()).toBe(true);

    throws = false;
    expect(body({})).toBe(1);
    expect(anySlotFailing()).toBe(false);
  });
});
