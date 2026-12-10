// @vitest-environment jsdom
//
// After primitive-carry removal, first-run/restorer gating must not suppress
// owner/host/managed-query settlement when a landed slot has zero live nodes.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createComponent,
  createContext,
  flush,
  NotReadyError,
  onCleanup,
  resetErrorHalt,
  useContext,
  type Component,
  type Context,
} from "solid-js";
import { render } from "@solidjs/web";

import type { CurrentClientApplicationPlanV1, SiteRecord, SlotId } from "@karst/atlas";

import { childOwnerKeys, resetChildOwners } from "../../src/image/child-owner";
import { clearFaults, ClientExecutionError, setClientDiagnosticSink } from "../../src/image/faults";
import {
  currentClient,
  installClientExecution,
  type ClientExecutionContext,
} from "../../src/image/install";
import { createServerIdentityCell } from "../../src/image/server-identities";
import { serverIdentities } from "./server-identities-fixture";
import {
  managedQueryReadBinderFor,
  type ManagedQueryRead,
} from "../../src/image/managed-query-read";
import * as managedQueryRead from "../../src/image/managed-query-read";
import { KST_ACTIVATION_TRANSACTION_FAILED } from "../../src/image/patch-codes";
import { LoaderFailure } from "../../src/image/patch-loader";
import { beginPatch } from "../../src/image/patch-transaction";
import { registryForStore } from "../../src/image/registry";
import * as siteMigration from "../../src/image/site-migration";
import { disposedHostCount, stableHostAt } from "../../src/image/stable-host";
import * as stableHost from "../../src/image/stable-host";
import { insert, template } from "../../src/image/web-backend";
import { mountRouteLevel } from "../../src/image/chain";

const originalBeginManagedQueryReplacement =
  managedQueryRead.beginManagedQuerySubscriberReplacement;
const originalExpireUnclaimedHostMoves = stableHost.expireUnclaimedHostMovesAfterReveal;

const S0: SlotId = "app/main.tsx#S0";
const S1: SlotId = "app/main.tsx#S1";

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

function site(id: string, decl: SlotId = S0): SiteRecord {
  return { id, nfId: `n-${id}`, decl, span: [1, 0, 20, 0] };
}

const mounted: Array<() => void> = [];

function mount(fn: () => unknown): { host: HTMLElement; dispose: () => void } {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const disposeRender = render(() => fn() as never, host);
  const dispose = () => {
    if (!mounted.includes(dispose)) return;
    mounted.splice(mounted.indexOf(dispose), 1);
    disposeRender();
    host.remove();
  };
  mounted.push(dispose);
  return { host, dispose };
}

function widget(log: { constructions: number; disposals: number }, throwOnDispose?: string) {
  return function Widget(): HTMLElement {
    log.constructions += 1;
    const el = document.createElement("button");
    onCleanup(() => {
      log.disposals += 1;
      if (throwOnDispose !== undefined) throw new Error(throwOnDispose);
    });
    return el;
  };
}

function hostBody(id: string): () => Node {
  const make = template(`<div id="${id}">x</div>`);
  return () => make();
}

function liveSize(store: ReturnType<typeof installClientExecution>, id: SlotId): number {
  return registryForStore(store).get(id)?.live.size ?? -1;
}

afterEach(() => {
  vi.restoreAllMocks();
  try {
    while (mounted.length > 0) mounted.pop()!();
  } catch {
    /* throwing child disposers must not skip reset */
  }
  try {
    resetChildOwners();
  } catch {
    /* throwing child disposers */
  }
  resetErrorHalt();
  try {
    currentClient().dispose();
  } catch {
    /* no store installed */
  }
  setClientDiagnosticSink(undefined);
  clearFaults();
  flush();
});

describe("native patch settlement after carry removal", () => {
  it("settles a successful patch when a landed slot has zero live nodes", async () => {
    const store = installClientExecution();
    const log = { constructions: 0, disposals: 0 };
    const Child = widget(log);
    store._$define(S0, () =>
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {}),
    );
    store._$define(S1, () => "idle");
    const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();
    expect(log.constructions).toBe(1);
    expect(liveSize(store, S1)).toBe(0);

    const tx = beginPatch(
      { write: [S0, S1], add: [], remove: [] },
      { store, report: () => undefined },
    );
    // Land the zero-live slot first. First-run gating used to pin settlement on that
    // slot forever, so the mounted sibling's child would stay held instead of sweeping.
    tx.land(S1, () => "successor-unmounted");
    expect(liveSize(store, S1)).toBe(0);
    tx.land(S0, () => "plain");
    await expect(tx.settled).resolves.toEqual({ landed: [S1, S0], failed: [] });

    expect(log.disposals).toBe(1);
    expect(childOwnerKeys()).toEqual({ live: [], held: [] });
    expect(host.textContent).toBe("plain");
    expect(liveSize(store, S1)).toBe(0);

    const later = mount(() => createComponent(store._$ref(S1) as Component, {}));
    flush();
    expect(later.host.textContent).toBe("successor-unmounted");
  });

  it("commits a prepared zero-live slot and still settles", async () => {
    const store = installClientExecution();
    const log = { constructions: 0, disposals: 0 };
    const Child = widget(log);
    store._$define(S0, () =>
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {}),
    );
    store._$define(S1, () => "idle");
    const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();
    expect(liveSize(store, S1)).toBe(0);

    const tx = beginPatch(
      { write: [S0, S1], add: [], remove: [] },
      { store, report: () => undefined, mode: "prepare" },
    );
    tx.land(S1, () => "successor-unmounted");
    tx.land(S0, () => "plain");
    await expect(tx.settled).resolves.toEqual({ landed: [S1, S0], failed: [] });
    flush();
    expect(log.disposals).toBe(0);
    expect(host.querySelector("button")).not.toBeNull();

    tx.commit();
    flush();
    expect(log.disposals).toBe(1);
    expect(childOwnerKeys()).toEqual({ live: [], held: [] });
    expect(host.textContent).toBe("plain");

    const later = mount(() => createComponent(store._$ref(S1) as Component, {}));
    flush();
    expect(later.host.textContent).toBe("successor-unmounted");
  });

  it("finishes managed-query replacement after a zero-live successful land", async () => {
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
    const body = () => {
      const read = openPatchQuery(store);
      return <span data-slot={S0}>{read()}</span>;
    };
    store._$define(S0, body);
    store._$define(S1, () => "idle");
    const rendered = mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();
    expect(rendered.host.textContent).toBe("checked");
    expect(opens).toBe(1);
    expect(liveSize(store, S1)).toBe(0);

    const tx = beginPatch(
      { write: [S0, S1], add: [], remove: [] },
      { store, report: () => undefined },
    );
    tx.land(S1, () => "successor-unmounted");
    tx.land(S0, body);
    await expect(tx.settled).resolves.toEqual({ landed: [S1, S0], failed: [] });
    flush();
    expect(rendered.host.textContent).toBe("checked");
    expect(opens).toBe(1);
    expect(producerDisposals).toBe(0);

    rendered.dispose();
    flush();
    expect(producerDisposals).toBe(1);
  });

  it("does not run success settlement when a zero-live sibling fails", async () => {
    const store = installClientExecution();
    const log = { constructions: 0, disposals: 0 };
    const Child = widget(log);
    store._$define(S0, () =>
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {}),
    );
    store._$define(S1, () => "idle");
    mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();
    expect(liveSize(store, S1)).toBe(0);

    const tx = beginPatch(
      { write: [S0, S1], add: [], remove: [] },
      { store, report: () => undefined },
    );
    tx.land(S0, () => "plain");
    tx.fail(S1, new LoaderFailure(S1, "/m/failed.js", "b3:failed", "fetch"));
    await expect(tx.settled).resolves.toEqual({ landed: [S0], failed: [S1] });
    flush();

    expect(log.disposals).toBe(0);
    expect(childOwnerKeys().held).toEqual(["s1"]);
  });

  it("abort keeps last-good and does not run success settlement", async () => {
    const store = installClientExecution();
    const log = { constructions: 0, disposals: 0 };
    const Child = widget(log);
    store._$define(S0, () =>
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {}),
    );
    store._$define(S1, () => "idle");
    const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();
    const first = host.querySelector("button");
    expect(first).not.toBeNull();
    expect(liveSize(store, S1)).toBe(0);

    const tx = beginPatch(
      { write: [S0, S1], add: [], remove: [] },
      { store, report: () => undefined, mode: "prepare" },
    );
    tx.land(S0, () => "plain");
    tx.land(S1, () => "successor-unmounted");
    await tx.settled;
    tx.abort();
    flush();
    tx.commit();
    flush();

    expect(host.querySelector("button")).toBe(first);
    expect(log.constructions).toBe(1);
    expect(log.disposals).toBe(0);
    expect(childOwnerKeys().live).toEqual(["s1"]);
  });

  it("reveal throw restores last-good and does not sweep", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const store = installClientExecution();
    const log = { constructions: 0, disposals: 0 };
    const Child = widget(log);
    store._$define(S0, () =>
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {}),
    );
    store._$define(S1, () => "idle");
    const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();
    const first = host.querySelector("button");
    expect(first).not.toBeNull();

    const tx = beginPatch(
      { write: [S0, S1], add: [], remove: [] },
      { store, report: () => undefined, mode: "prepare" },
    );
    tx.land(S1, () => "successor-unmounted");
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
    expect((thrown as ClientExecutionError).params).toEqual({
      component: "patch-transaction",
      phase: "apply",
      slot: S0,
      detail: "Error: successor-body-boom",
    });
    flush();

    expect(host.querySelector("button")).toBe(first);
    expect(log.constructions).toBe(1);
    expect(log.disposals).toBe(0);
    expect(childOwnerKeys().live).toEqual(["s1"]);
  });

  it("names a pending read that fails a reveal in its KST_ACTIVATION_TRANSACTION_FAILED detail", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const store = installClientExecution();
    store._$define(S0, () => "idle");
    const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();

    const tx = beginPatch(
      { write: [S0], add: [], remove: [] },
      { store, report: () => undefined, mode: "prepare" },
    );
    tx.land(S0, () => {
      throw new NotReadyError(null);
    });
    await tx.settled;
    let thrown: unknown;
    try {
      tx.commit();
    } catch (error) {
      thrown = error;
    }
    expect((thrown as ClientExecutionError).params).toEqual({
      component: "patch-transaction",
      phase: "apply",
      slot: S0,
      detail: "NotReadyError: read of a pending value",
    });
    flush();
    expect(host.textContent).toBe("idle");
  });

  it("restores last-good child identity when a no-sites removal reveal throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const store = installClientExecution();
    const log = { constructions: 0, disposals: 0 };
    const Child = widget(log);
    const row: SlotId = "app/main.tsx#Row";
    store._$define(row, () =>
      createComponent(store._$at(Child as Component, site("s1", row), "site") as Component, {}),
    );
    store._$define(S0, () =>
      createComponent(store._$at(store._$ref(row), site("s0", S0), "site") as Component, {}),
    );
    const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();
    const first = host.querySelector("button");
    const before = childOwnerKeys();
    expect(first).not.toBeNull();
    expect(before.live.length).toBe(1);
    expect(log.constructions).toBe(1);

    const tx = beginPatch(
      { write: [S0], add: [], remove: [row] },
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

    expect(host.querySelector("button")).toBe(first);
    expect(childOwnerKeys()).toEqual(before);
    expect(first!.isConnected).toBe(true);
    expect(log.constructions).toBe(1);
    expect(log.disposals).toBe(0);
  });

  it("live sites-present sole failed write restores the removed child so retry cannot orphan it", async () => {
    const store = installClientExecution();
    const log = { constructions: 0, disposals: 0 };
    const Child = widget(log);
    const row: SlotId = "app/main.tsx#Row";
    store._$define(row, () =>
      createComponent(store._$at(Child as Component, site("s1", row), "site") as Component, {}),
    );
    store._$define(S1, () => "idle");
    const { host } = mount(() => createComponent(store._$ref(row) as Component, {}));
    const writeHost = mount(() => createComponent(store._$ref(S1) as Component, {}));
    flush();
    const first = host.querySelector("button");
    const before = childOwnerKeys();
    expect(first).not.toBeNull();
    expect(before.live.length).toBe(1);
    expect(log.constructions).toBe(1);
    expect(writeHost.host.textContent).toBe("idle");

    const applicationPlan: Pick<CurrentClientApplicationPlanV1, "renames" | "disposals"> = {
      renames: [],
      disposals: [],
    };
    const tx = beginPatch(
      { write: [S1], add: [], remove: [row] },
      { store, applicationPlan, report: () => undefined },
    );
    tx.fail(S1, new LoaderFailure(S1, "/m/failed.js", "b3:failed", "fetch"));
    await expect(tx.settled).resolves.toEqual({ landed: [], failed: [S1] });
    flush();

    expect(registryForStore(store).get(row)?.removed).toBe(false);
    expect(host.querySelector("button")).toBe(first);
    expect(childOwnerKeys()).toEqual(before);
    expect(first!.isConnected).toBe(true);
    expect(log.constructions).toBe(1);
    expect(log.disposals).toBe(0);
    expect(writeHost.host.textContent).toBe("");

    const retry = beginPatch(
      { write: [S1], add: [], remove: [row] },
      { store, applicationPlan, report: () => undefined },
    );
    retry.land(S1, () => "repaired");
    await expect(retry.settled).resolves.toEqual({ landed: [S1], failed: [] });
    flush();

    expect(registryForStore(store).get(row)?.removed).toBe(true);
    expect(log.disposals).toBe(1);
    expect(childOwnerKeys()).toEqual({ live: [], held: [] });
    expect(host.querySelector("button")).toBeNull();
    expect(first!.isConnected).toBe(false);
    expect(writeHost.host.textContent).toBe("repaired");
  });

  it("disposes retired children after a successful no-sites removal", async () => {
    const store = installClientExecution();
    const log = { constructions: 0, disposals: 0 };
    const Child = widget(log);
    const row: SlotId = "app/main.tsx#Row";
    store._$define(row, () =>
      createComponent(store._$at(Child as Component, site("s1", row), "site") as Component, {}),
    );
    store._$define(S0, () =>
      createComponent(store._$at(store._$ref(row), site("s0", S0), "site") as Component, {}),
    );
    const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();
    expect(log.constructions).toBe(1);
    expect(childOwnerKeys().live.length).toBe(1);

    const tx = beginPatch(
      { write: [S0], add: [], remove: [row] },
      { store, report: () => undefined },
    );
    tx.land(S0, () => "plain");
    await expect(tx.settled).resolves.toEqual({ landed: [S0], failed: [] });
    flush();

    expect(log.disposals).toBe(1);
    expect(childOwnerKeys()).toEqual({ live: [], held: [] });
    expect(host.textContent).toBe("plain");
    expect(host.querySelector("button")).toBeNull();
  });

  it("early retire cleanup throw still disposes later children and keeps the no-sites successor", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const store = installClientExecution();
    const early = { constructions: 0, disposals: 0 };
    const later = { constructions: 0, disposals: 0 };
    const Early = widget(early, "early-retire-boom");
    const Later = widget(later);
    const row: SlotId = "app/main.tsx#Row";
    store._$define(row, () => [
      createComponent(store._$at(Early as Component, site("s1", row), "site") as Component, {}),
      createComponent(store._$at(Later as Component, site("s2", row), "site") as Component, {}),
    ]);
    store._$define(S0, () =>
      createComponent(store._$at(store._$ref(row), site("s0", S0), "site") as Component, {}),
    );
    const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();
    const first = host.querySelectorAll("button")[0];
    const second = host.querySelectorAll("button")[1];
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    const reports: Array<{
      readonly code: string;
      readonly params: { readonly phase?: unknown; readonly component?: unknown };
    }> = [];
    const tx = beginPatch(
      { write: [S0], add: [], remove: [row] },
      { store, report: (row) => reports.push(row), mode: "prepare" },
    );
    tx.land(S0, () => <span data-slot={S0}>successor</span>);
    await tx.settled;
    expect(() => tx.commit()).not.toThrow();
    flush();

    const rows = reports.filter((row) => row.code === KST_ACTIVATION_TRANSACTION_FAILED);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.params.component).toBe("patch-transaction");
    expect(rows[0]!.params.phase).toBe("cleanup");
    expect(early.disposals).toBe(1);
    expect(later.disposals).toBe(1);
    expect(host.textContent).toBe("successor");
    expect(childOwnerKeys()).toEqual({ live: [], held: [] });
    expect(first!.isConnected).toBe(false);
    expect(second!.isConnected).toBe(false);
  });

  it("overlapping prepared patches cannot steal or delete retirement journals", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const store = installClientExecution();
    const rowLog = { constructions: 0, disposals: 0 };
    const sideLog = { constructions: 0, disposals: 0 };
    const RowChild = widget(rowLog);
    const SideChild = widget(sideLog);
    const row: SlotId = "app/main.tsx#Row";
    const side: SlotId = "app/main.tsx#Side";
    store._$define(row, () =>
      createComponent(store._$at(RowChild as Component, site("s1", row), "site") as Component, {}),
    );
    store._$define(side, () =>
      createComponent(
        store._$at(SideChild as Component, site("s2", side), "site") as Component,
        {},
      ),
    );
    store._$define(S0, () => "idle-a");
    store._$define(S1, () => "idle-b");
    const firstMount = mount(() => createComponent(store._$ref(row) as Component, {}));
    const secondMount = mount(() => createComponent(store._$ref(side) as Component, {}));
    const writeA = mount(() => createComponent(store._$ref(S0) as Component, {}));
    const writeB = mount(() => createComponent(store._$ref(S1) as Component, {}));
    flush();
    const first = firstMount.host.querySelector("button");
    const second = secondMount.host.querySelector("button");
    const before = childOwnerKeys();
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect([...before.live].sort()).toEqual(["s1", "s2"]);

    const txA = beginPatch(
      { write: [S0], add: [], remove: [row] },
      { store, report: () => undefined, mode: "prepare" },
    );
    const txB = beginPatch(
      { write: [S1], add: [], remove: [side] },
      { store, report: () => undefined, mode: "prepare" },
    );
    txA.land(S0, () => {
      throw new Error("successor-a-boom");
    });
    txB.land(S1, () => {
      throw new Error("successor-b-boom");
    });
    await txA.settled;
    await txB.settled;

    let thrownA: unknown;
    try {
      txA.commit();
    } catch (error) {
      thrownA = error;
    }
    expect(thrownA).toBeInstanceOf(ClientExecutionError);
    expect((thrownA as ClientExecutionError).code).toBe(KST_ACTIVATION_TRANSACTION_FAILED);
    expect(firstMount.host.querySelector("button")).toBe(first);
    expect(rowLog.disposals).toBe(0);
    expect(sideLog.disposals).toBe(0);

    let thrownB: unknown;
    try {
      txB.commit();
    } catch (error) {
      thrownB = error;
    }
    expect(thrownB).toBeInstanceOf(ClientExecutionError);
    expect((thrownB as ClientExecutionError).code).toBe(KST_ACTIVATION_TRANSACTION_FAILED);

    expect(firstMount.host.querySelector("button")).toBe(first);
    expect(secondMount.host.querySelector("button")).toBe(second);
    expect([...childOwnerKeys().live].sort()).toEqual(["s1", "s2"]);
    expect(childOwnerKeys().held).toEqual([]);
    expect(first!.isConnected).toBe(true);
    expect(second!.isConnected).toBe(true);
    expect(rowLog.constructions).toBe(1);
    expect(sideLog.constructions).toBe(1);
    expect(rowLog.disposals).toBe(0);
    expect(sideLog.disposals).toBe(0);
    expect(writeA.host.textContent).toBe("idle-a");
    expect(writeB.host.textContent).toBe("idle-b");
  });

  it("rename-plus-remove rollback restores exactly one original child identity", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const store = installClientExecution();
    const log = { constructions: 0, disposals: 0 };
    const Child = widget(log);
    store._$define(S0, () =>
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {}),
    );
    store._$define(S1, () => "idle");
    const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
    const writeHost = mount(() => createComponent(store._$ref(S1) as Component, {}));
    flush();
    const first = host.querySelector("button");
    const before = childOwnerKeys();
    expect(first).not.toBeNull();
    expect(before.live).toEqual(["s1"]);
    expect(log.constructions).toBe(1);

    const applicationPlan: Pick<CurrentClientApplicationPlanV1, "renames" | "disposals"> = {
      renames: [
        {
          declarationSlot: S0,
          from: [{ kind: "site", site: "s1" }],
          to: [{ kind: "site", site: "s2" }],
        },
      ],
      disposals: [],
    };
    const tx = beginPatch(
      { write: [S1], add: [], remove: [S0] },
      { store, applicationPlan, report: () => undefined, mode: "prepare" },
    );
    tx.land(S1, () => {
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

    expect(host.querySelector("button")).toBe(first);
    expect(childOwnerKeys()).toEqual(before);
    expect(childOwnerKeys().live).toEqual(["s1"]);
    expect(first!.isConnected).toBe(true);
    expect(log.constructions).toBe(1);
    expect(log.disposals).toBe(0);
    expect(writeHost.host.textContent).toBe("idle");
  });

  it("rolls back last-good host identity when a prepared sites-migration reveal throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const store = installClientExecution();
    const log = { constructions: 0, disposals: 0 };
    const Child = widget(log);
    const draft: SlotId = "app/main.tsx#Draft";
    const label: SlotId = "app/main.tsx#Label";
    const marker: SlotId = "app/main.tsx#Marker";
    store._$define(draft, hostBody("a"));
    store._$define(label, hostBody("b"));
    store._$define(marker, () => [
      createComponent(store._$at(store._$ref(draft), site("s1", marker), "site") as Component, {}),
      createComponent(store._$at(store._$ref(label), site("s2", marker), "site") as Component, {}),
      createComponent(store._$at(Child as Component, site("s3", marker), "site") as Component, {}),
    ]);
    const { host } = mount(() => createComponent(store._$ref(marker) as Component, {}));
    flush();
    const nodeA = host.querySelector("#a");
    const nodeB = host.querySelector("#b");
    expect(nodeA).not.toBeNull();
    expect(nodeB).not.toBeNull();
    expect(stableHostAt(["s1"], 0), "setup host s1").toBe(nodeA);
    expect(stableHostAt(["s2"], 0), "setup host s2").toBe(nodeB);
    expect(childOwnerKeys().live).toEqual(["s3"]);

    const applicationPlan: Pick<CurrentClientApplicationPlanV1, "renames" | "disposals"> = {
      renames: [
        {
          declarationSlot: marker,
          from: [{ kind: "site", site: "s2" }],
          to: [{ kind: "site", site: "s1" }],
        },
      ],
      disposals: [{ declarationSlot: marker, path: [{ kind: "site", site: "s1" }] }],
    };
    const tx = beginPatch(
      { write: [marker], add: [], remove: [] },
      { store, applicationPlan, report: () => undefined, mode: "prepare" },
    );
    tx.land(marker, () => {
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

    expect(host.querySelector("#a"), "rolled-back #a").toBe(nodeA);
    expect(host.querySelector("#b"), "rolled-back #b").toBe(nodeB);
    expect(stableHostAt(["s1"], 0), "rolled-back host s1").toBe(nodeA);
    expect(stableHostAt(["s2"], 0), "rolled-back host s2").toBe(nodeB);
    expect(nodeA!.isConnected).toBe(true);
    expect(nodeB!.isConnected).toBe(true);
    expect(log.constructions).toBe(1);
    expect(log.disposals).toBe(0);
    expect(childOwnerKeys().live).toEqual(["s3"]);
    expect(childOwnerKeys().held).toEqual([]);
  });

  it("rolls back last-good child identity when a prepared child site-migration reveal throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const store = installClientExecution();
    const leaving = { constructions: 0, disposals: 0 };
    const shifting = { constructions: 0, disposals: 0 };
    const Leaving = widget(leaving);
    const Shifting = widget(shifting);
    const marker: SlotId = "app/main.tsx#Marker";
    store._$define(marker, () => [
      createComponent(
        store._$at(Leaving as Component, site("s1", marker), "site") as Component,
        {},
      ),
      createComponent(
        store._$at(Shifting as Component, site("s2", marker), "site") as Component,
        {},
      ),
    ]);
    const { host } = mount(() => createComponent(store._$ref(marker) as Component, {}));
    flush();
    const first = host.querySelectorAll("button")[0];
    const second = host.querySelectorAll("button")[1];
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect([...childOwnerKeys().live].sort()).toEqual(["s1", "s2"]);

    const applicationPlan: Pick<CurrentClientApplicationPlanV1, "renames" | "disposals"> = {
      renames: [
        {
          declarationSlot: marker,
          from: [{ kind: "site", site: "s2" }],
          to: [{ kind: "site", site: "s1" }],
        },
      ],
      disposals: [{ declarationSlot: marker, path: [{ kind: "site", site: "s1" }] }],
    };
    const tx = beginPatch(
      { write: [marker], add: [], remove: [] },
      { store, applicationPlan, report: () => undefined, mode: "prepare" },
    );
    tx.land(marker, () => {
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
    expect((thrown as ClientExecutionError).params.phase).toBe("apply");

    expect(host.querySelectorAll("button")[0], "rolled-back leaving child").toBe(first);
    expect(host.querySelectorAll("button")[1], "rolled-back shifting child").toBe(second);
    expect([...childOwnerKeys().live].sort()).toEqual(["s1", "s2"]);
    expect(childOwnerKeys().held).toEqual([]);
    expect(first!.isConnected).toBe(true);
    expect(second!.isConnected).toBe(true);
    expect(leaving.disposals).toBe(0);
    expect(shifting.disposals).toBe(0);
    expect(host.textContent).not.toContain("successor");
  });

  it("migration rollback throw on reveal failure reports phase rollback once", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const originalCreate = siteMigration.createMigrationJournal;
    vi.spyOn(siteMigration, "createMigrationJournal").mockImplementation(() => {
      const journal = originalCreate();
      const move = journal.move.bind(journal);
      journal.move = (revert) => {
        move(() => {
          revert();
          throw new Error("rollback-callback-boom");
        });
      };
      return journal;
    });
    const store = installClientExecution();
    const leaving = { constructions: 0, disposals: 0 };
    const shifting = { constructions: 0, disposals: 0 };
    const Leaving = widget(leaving);
    const Shifting = widget(shifting);
    const marker: SlotId = "app/main.tsx#Marker";
    store._$define(marker, () => [
      createComponent(
        store._$at(Leaving as Component, site("s1", marker), "site") as Component,
        {},
      ),
      createComponent(
        store._$at(Shifting as Component, site("s2", marker), "site") as Component,
        {},
      ),
    ]);
    const { host } = mount(() => createComponent(store._$ref(marker) as Component, {}));
    flush();
    const first = host.querySelectorAll("button")[0];
    const second = host.querySelectorAll("button")[1];
    const reports: Array<{
      readonly code: string;
      readonly params: { readonly phase?: unknown };
    }> = [];
    const applicationPlan: Pick<CurrentClientApplicationPlanV1, "renames" | "disposals"> = {
      renames: [
        {
          declarationSlot: marker,
          from: [{ kind: "site", site: "s2" }],
          to: [{ kind: "site", site: "s1" }],
        },
      ],
      disposals: [{ declarationSlot: marker, path: [{ kind: "site", site: "s1" }] }],
    };
    const tx = beginPatch(
      { write: [marker], add: [], remove: [] },
      { store, applicationPlan, report: (row) => reports.push(row), mode: "prepare" },
    );
    tx.land(marker, () => {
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
    const rows = reports.filter((row) => row.code === KST_ACTIVATION_TRANSACTION_FAILED);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.params.phase).toBe("rollback");
    expect([...childOwnerKeys().live].sort()).toEqual(["s1", "s2"]);
    expect(childOwnerKeys().held).toEqual([]);
    expect(host.querySelectorAll("button")[0], "rolled-back leaving child").toBe(first);
    expect(host.querySelectorAll("button")[1], "rolled-back shifting child").toBe(second);
    expect(first!.isConnected).toBe(true);
    expect(second!.isConnected).toBe(true);
    expect(leaving.disposals).toBe(0);
    expect(shifting.disposals).toBe(0);
  });

  it("zero-live success releases owner, host, and query once without a caller flush", async () => {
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
    const log = { constructions: 0, disposals: 0 };
    const Child = widget(log);
    const hostSlot: SlotId = "app/main.tsx#Host";
    store._$define(hostSlot, hostBody("a"));
    store._$define(S0, () => {
      const read = openPatchQuery(store);
      return [
        createComponent(store._$at(store._$ref(hostSlot), site("s1", S0), "site") as Component, {}),
        createComponent(store._$at(Child as Component, site("s2"), "site") as Component, {}),
        <span data-slot={S0}>{read()}</span>,
      ];
    });
    store._$define(S1, () => "idle");
    const rendered = mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();
    expect(log.constructions).toBe(1);
    expect(rendered.host.querySelector("#a")).not.toBeNull();
    expect(stableHostAt(["s1"], 0)).toBe(rendered.host.querySelector("#a"));
    expect(rendered.host.textContent).toContain("checked");
    expect(opens).toBe(1);
    expect(liveSize(store, S1)).toBe(0);
    const beforeHostDisposals = disposedHostCount();
    const applicationPlan: Pick<CurrentClientApplicationPlanV1, "renames" | "disposals"> = {
      renames: [],
      disposals: [{ declarationSlot: S0, path: [{ kind: "site", site: "s1" }] }],
    };

    const tx = beginPatch(
      { write: [S0, S1], add: [], remove: [] },
      { store, applicationPlan, report: () => undefined },
    );
    tx.land(S1, () => "successor-unmounted");
    tx.land(S0, () => "plain");
    await expect(tx.settled).resolves.toEqual({ landed: [S1, S0], failed: [] });

    expect(log.disposals).toBe(1);
    expect(childOwnerKeys()).toEqual({ live: [], held: [] });
    expect(rendered.host.textContent).toBe("plain");
    expect(rendered.host.querySelector("#a")).toBeNull();
    expect(stableHostAt(["s1"], 0)).toBeUndefined();
    expect(disposedHostCount()).toBe(beforeHostDisposals + 1);
    expect(producerDisposals).toBe(1);
    expect(opens).toBe(1);

    flush();
    expect(log.disposals).toBe(1);
    expect(producerDisposals).toBe(1);
    expect(disposedHostCount()).toBe(beforeHostDisposals + 1);
  });

  it("expires a migrated host exactly once after successful settlement", async () => {
    const store = installClientExecution(undefined, PATCH_EXECUTION);
    const draft: SlotId = "app/main.tsx#Draft";
    const label: SlotId = "app/main.tsx#Label";
    const marker: SlotId = "app/main.tsx#Marker";
    store._$define(draft, hostBody("a"));
    store._$define(label, hostBody("b"));
    store._$define(marker, () => [
      createComponent(store._$at(store._$ref(draft), site("s1", marker), "site") as Component, {}),
      createComponent(store._$at(store._$ref(label), site("s2", marker), "site") as Component, {}),
    ]);
    const { host } = mount(() => createComponent(store._$ref(marker) as Component, {}));
    flush();
    const nodeB = host.querySelector("#b");
    expect(stableHostAt(["s1"], 0)).toBe(host.querySelector("#a"));
    expect(stableHostAt(["s2"], 0)).toBe(nodeB);
    const beforeDisposals = disposedHostCount();
    const applicationPlan: Pick<CurrentClientApplicationPlanV1, "renames" | "disposals"> = {
      renames: [
        {
          declarationSlot: marker,
          from: [{ kind: "site", site: "s2" }],
          to: [{ kind: "site", site: "s1" }],
        },
      ],
      disposals: [{ declarationSlot: marker, path: [{ kind: "site", site: "s1" }] }],
    };
    const tx = beginPatch(
      { write: [marker], add: [], remove: [] },
      { store, applicationPlan, report: () => undefined },
    );
    tx.land(marker, () =>
      createComponent(store._$at(store._$ref(label), site("s1", marker), "site") as Component, {}),
    );
    await expect(tx.settled).resolves.toEqual({ landed: [marker], failed: [] });

    expect(host.querySelector("#b")).toBe(nodeB);
    expect(stableHostAt(["s1"], 0)).toBe(nodeB);
    expect(stableHostAt(["s2"], 0)).toBeUndefined();
    expect(host.querySelector("#a")).toBeNull();
    expect(disposedHostCount()).toBe(beforeDisposals + 1);

    flush();
    expect(host.querySelector("#b")).toBe(nodeB);
    expect(stableHostAt(["s1"], 0)).toBe(nodeB);
    expect(disposedHostCount()).toBe(beforeDisposals + 1);
  });
});

describe("post-finalization cleanup faults", () => {
  type Report = {
    readonly code: string;
    readonly params: { readonly phase?: unknown; readonly component?: unknown };
  };

  function queryFacet() {
    let opens = 0;
    let producerDisposals = 0;
    return {
      opens: () => opens,
      producerDisposals: () => producerDisposals,
      facet: {
        open: (
          request: { readonly generation: number },
          sink: { publish(value: object): void },
        ) => {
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
    };
  }

  function querySpan(store: ReturnType<typeof installClientExecution>) {
    const read = openPatchQuery(store);
    return <span data-slot={S0}>{read()}</span>;
  }

  function spyQueryFinish(order: string[], throwFromFinish = false) {
    vi.spyOn(managedQueryRead, "beginManagedQuerySubscriberReplacement").mockImplementation(
      (client, slots) => {
        const finish = originalBeginManagedQueryReplacement(client, slots);
        return () => {
          finish();
          order.push("query-finish");
          if (throwFromFinish) throw new Error("query-finish-boom");
        };
      },
    );
  }

  function expectCleanupReport(reports: Report[]) {
    const rows = reports.filter((row) => row.code === KST_ACTIVATION_TRANSACTION_FAILED);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.params.component).toBe("patch-transaction");
    expect(rows[0]!.params.phase).toBe("cleanup");
  }

  it("early parked-disposal throw still disposes later parked children and keeps the successor", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const query = queryFacet();
    const store = installClientExecution(undefined, { ...PATCH_EXECUTION, facet: query.facet });
    const early = { constructions: 0, disposals: 0 };
    const later = { constructions: 0, disposals: 0 };
    const Early = widget(early, "early-park-boom");
    const Later = widget(later);
    store._$define(S0, () => [
      createComponent(store._$at(Early as Component, site("s1"), "site") as Component, {}),
      createComponent(store._$at(Later as Component, site("s2"), "site") as Component, {}),
      querySpan(store),
    ]);
    const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();
    const first = host.querySelectorAll("button")[0];
    const second = host.querySelectorAll("button")[1];
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    const order: string[] = [];
    spyQueryFinish(order);
    const reports: Report[] = [];
    const applicationPlan: Pick<CurrentClientApplicationPlanV1, "renames" | "disposals"> = {
      renames: [],
      disposals: [
        { declarationSlot: S0, path: [{ kind: "site", site: "s1" }] },
        { declarationSlot: S0, path: [{ kind: "site", site: "s2" }] },
      ],
    };
    const tx = beginPatch(
      { write: [S0], add: [], remove: [] },
      { store, applicationPlan, report: (row) => reports.push(row), mode: "prepare" },
    );
    tx.land(S0, () => <span data-slot={S0}>successor</span>);
    await tx.settled;
    expect(() => tx.commit()).not.toThrow();
    flush();

    expectCleanupReport(reports);
    expect(order).toEqual(["query-finish"]);
    expect(early.disposals).toBe(1);
    expect(later.disposals).toBe(1);
    expect(host.textContent).toBe("successor");
    expect(childOwnerKeys()).toEqual({ live: [], held: [] });
    expect(first!.isConnected).toBe(false);
    expect(second!.isConnected).toBe(false);
    expect(query.opens()).toBe(1);
  });

  it("early held-sweep throw still disposes later held children and keeps the successor", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const query = queryFacet();
    const store = installClientExecution(undefined, { ...PATCH_EXECUTION, facet: query.facet });
    const early = { constructions: 0, disposals: 0 };
    const later = { constructions: 0, disposals: 0 };
    const Early = widget(early, "early-sweep-boom");
    const Later = widget(later);
    store._$define(S0, () => [
      createComponent(store._$at(Early as Component, site("s1"), "site") as Component, {}),
      createComponent(store._$at(Later as Component, site("s2"), "site") as Component, {}),
      querySpan(store),
    ]);
    const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();
    const first = host.querySelectorAll("button")[0];
    const second = host.querySelectorAll("button")[1];
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    const order: string[] = [];
    spyQueryFinish(order);
    const reports: Report[] = [];
    const tx = beginPatch(
      { write: [S0], add: [], remove: [] },
      { store, report: (row) => reports.push(row), mode: "prepare" },
    );
    tx.land(S0, () => <span data-slot={S0}>successor</span>);
    await tx.settled;
    expect(() => tx.commit()).not.toThrow();
    flush();

    expectCleanupReport(reports);
    expect(order).toEqual(["query-finish"]);
    expect(early.disposals).toBe(1);
    expect(later.disposals).toBe(1);
    expect(host.textContent).toBe("successor");
    expect(childOwnerKeys()).toEqual({ live: [], held: [] });
    expect(first!.isConnected).toBe(false);
    expect(second!.isConnected).toBe(false);
  });

  it("journal park commit throw still runs later cleanup and keeps the successor", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const query = queryFacet();
    const store = installClientExecution(undefined, { ...PATCH_EXECUTION, facet: query.facet });
    const parked = { constructions: 0, disposals: 0 };
    const shifting = { constructions: 0, disposals: 0 };
    const Parked = widget(parked, "journal-park-boom");
    const Shifting = widget(shifting);
    const draft: SlotId = "app/main.tsx#Draft";
    const label: SlotId = "app/main.tsx#Label";
    store._$define(draft, hostBody("a"));
    store._$define(label, hostBody("b"));
    store._$define(S0, () => [
      createComponent(store._$at(store._$ref(draft), site("s3", S0), "site") as Component, {}),
      createComponent(store._$at(store._$ref(label), site("s4", S0), "site") as Component, {}),
      createComponent(store._$at(Parked as Component, site("s1"), "site") as Component, {}),
      createComponent(store._$at(Shifting as Component, site("s2"), "site") as Component, {}),
      querySpan(store),
    ]);
    const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();
    const first = host.querySelectorAll("button")[0];
    const second = host.querySelectorAll("button")[1];
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    const order: string[] = [];
    spyQueryFinish(order);
    const reports: Report[] = [];
    const beforeHostDisposals = disposedHostCount();
    const applicationPlan: Pick<CurrentClientApplicationPlanV1, "renames" | "disposals"> = {
      renames: [
        {
          declarationSlot: S0,
          from: [{ kind: "site", site: "s2" }],
          to: [{ kind: "site", site: "s1" }],
        },
        {
          declarationSlot: S0,
          from: [{ kind: "site", site: "s4" }],
          to: [{ kind: "site", site: "s3" }],
        },
      ],
      disposals: [
        { declarationSlot: S0, path: [{ kind: "site", site: "s1" }] },
        { declarationSlot: S0, path: [{ kind: "site", site: "s3" }] },
      ],
    };
    const tx = beginPatch(
      { write: [S0], add: [], remove: [] },
      { store, applicationPlan, report: (row) => reports.push(row), mode: "prepare" },
    );
    tx.land(S0, () => [
      createComponent(store._$at(Shifting as Component, site("s1"), "site") as Component, {}),
      <span data-slot={S0}>successor</span>,
    ]);
    await tx.settled;
    expect(() => tx.commit()).not.toThrow();
    flush();

    expectCleanupReport(reports);
    expect(order).toEqual(["query-finish"]);
    expect(parked.disposals).toBe(1);
    expect(host.textContent).toContain("successor");
    expect(childOwnerKeys().live).toEqual(["s1"]);
    expect(childOwnerKeys().held).toEqual([]);
    expect(second!.isConnected).toBe(true);
    expect(first!.isConnected).toBe(false);
    expect(query.opens()).toBe(1);
    expect(stableHostAt(["s3"], 0)).toBeUndefined();
    expect(stableHostAt(["s4"], 0)).toBeUndefined();
    expect(disposedHostCount()).toBeGreaterThan(beforeHostDisposals);
  });

  it("child sweep disposal throw still runs later cleanup and keeps the successor", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const query = queryFacet();
    const store = installClientExecution(undefined, { ...PATCH_EXECUTION, facet: query.facet });
    const leaving = { constructions: 0, disposals: 0 };
    const Leaving = widget(leaving, "sweep-dispose-boom");
    const draft: SlotId = "app/main.tsx#Draft";
    const label: SlotId = "app/main.tsx#Label";
    store._$define(draft, hostBody("a"));
    store._$define(label, hostBody("b"));
    store._$define(S0, () => [
      createComponent(store._$at(store._$ref(draft), site("s1", S0), "site") as Component, {}),
      createComponent(store._$at(store._$ref(label), site("s3", S0), "site") as Component, {}),
      createComponent(store._$at(Leaving as Component, site("s2"), "site") as Component, {}),
      querySpan(store),
    ]);
    const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();
    const first = host.querySelector("button");
    expect(first).not.toBeNull();
    const beforeHostDisposals = disposedHostCount();
    const order: string[] = [];
    spyQueryFinish(order);
    const reports: Report[] = [];
    const applicationPlan: Pick<CurrentClientApplicationPlanV1, "renames" | "disposals"> = {
      renames: [
        {
          declarationSlot: S0,
          from: [{ kind: "site", site: "s3" }],
          to: [{ kind: "site", site: "s1" }],
        },
      ],
      disposals: [{ declarationSlot: S0, path: [{ kind: "site", site: "s1" }] }],
    };
    const tx = beginPatch(
      { write: [S0], add: [], remove: [] },
      { store, applicationPlan, report: (row) => reports.push(row), mode: "prepare" },
    );
    tx.land(S0, () => <span data-slot={S0}>successor</span>);
    await tx.settled;
    expect(() => tx.commit()).not.toThrow();
    flush();

    expectCleanupReport(reports);
    expect(order).toEqual(["query-finish"]);
    expect(leaving.disposals).toBe(1);
    expect(host.textContent).toBe("successor");
    expect(childOwnerKeys().live).toEqual([]);
    expect(first!.isConnected).toBe(false);
    expect(stableHostAt(["s1"], 0)).toBeUndefined();
    expect(stableHostAt(["s3"], 0)).toBeUndefined();
    expect(disposedHostCount()).toBeGreaterThan(beforeHostDisposals);
  });

  it("host expire disposal throw still runs later cleanup and keeps the successor", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const query = queryFacet();
    const store = installClientExecution(undefined, { ...PATCH_EXECUTION, facet: query.facet });
    const childLog = { constructions: 0, disposals: 0 };
    const Child = widget(childLog);
    const draft: SlotId = "app/main.tsx#Draft";
    const label: SlotId = "app/main.tsx#Label";
    store._$define(draft, hostBody("a"));
    store._$define(label, hostBody("b"));
    store._$define(S0, () => [
      createComponent(store._$at(store._$ref(draft), site("s1", S0), "site") as Component, {}),
      createComponent(store._$at(store._$ref(label), site("s2", S0), "site") as Component, {}),
      createComponent(store._$at(Child as Component, site("s3"), "site") as Component, {}),
      querySpan(store),
    ]);
    const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();
    const nodeB = host.querySelector("#b");
    expect(nodeB).not.toBeNull();
    const order: string[] = [];
    spyQueryFinish(order);
    // Successor "plain" already detaches the moved host, so parent.removeChild
    // is not a feasible expire injection. Throw from the expire step after it runs.
    vi.spyOn(stableHost, "expireUnclaimedHostMovesAfterReveal").mockImplementation((...args) => {
      originalExpireUnclaimedHostMoves(...args);
      order.push("expire");
      throw new Error("host-expire-boom");
    });
    const reports: Report[] = [];
    const applicationPlan: Pick<CurrentClientApplicationPlanV1, "renames" | "disposals"> = {
      renames: [
        {
          declarationSlot: S0,
          from: [{ kind: "site", site: "s2" }],
          to: [{ kind: "site", site: "s1" }],
        },
      ],
      disposals: [{ declarationSlot: S0, path: [{ kind: "site", site: "s1" }] }],
    };
    const tx = beginPatch(
      { write: [S0], add: [], remove: [] },
      { store, applicationPlan, report: (row) => reports.push(row), mode: "prepare" },
    );
    tx.land(S0, () => <span data-slot={S0}>successor</span>);
    await tx.settled;
    expect(() => tx.commit()).not.toThrow();
    flush();

    expectCleanupReport(reports);
    expect(order).toEqual(["expire", "query-finish"]);
    expect(host.textContent).toBe("successor");
    expect(childLog.disposals).toBe(1);
    expect(childOwnerKeys()).toEqual({ live: [], held: [] });
    expect(stableHostAt(["s1"], 0)).toBeUndefined();
    expect(stableHostAt(["s2"], 0)).toBeUndefined();
  });

  it("managed-query finish throw reports cleanup and keeps the successor", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const query = queryFacet();
    const store = installClientExecution(undefined, { ...PATCH_EXECUTION, facet: query.facet });
    const childLog = { constructions: 0, disposals: 0 };
    const Child = widget(childLog);
    store._$define(S0, () => [
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {}),
      querySpan(store),
    ]);
    const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();
    const order: string[] = [];
    spyQueryFinish(order, true);
    const reports: Report[] = [];
    const tx = beginPatch(
      { write: [S0], add: [], remove: [] },
      { store, report: (row) => reports.push(row), mode: "prepare" },
    );
    tx.land(S0, () => <span data-slot={S0}>successor</span>);
    await tx.settled;
    expect(() => tx.commit()).not.toThrow();
    flush();

    expectCleanupReport(reports);
    expect(order).toEqual(["query-finish"]);
    expect(host.textContent).toBe("successor");
    expect(childLog.disposals).toBe(1);
    expect(childOwnerKeys()).toEqual({ live: [], held: [] });
  });

  it("hostile cleanup report does not reopen rollback", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const store = installClientExecution();
    const leaving = { constructions: 0, disposals: 0 };
    const Leaving = widget(leaving, "journal-park-boom");
    store._$define(S0, () =>
      createComponent(store._$at(Leaving as Component, site("s1"), "site") as Component, {}),
    );
    const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();
    const reports: Report[] = [];
    const applicationPlan: Pick<CurrentClientApplicationPlanV1, "renames" | "disposals"> = {
      renames: [],
      disposals: [{ declarationSlot: S0, path: [{ kind: "site", site: "s1" }] }],
    };
    const tx = beginPatch(
      { write: [S0], add: [], remove: [] },
      {
        store,
        applicationPlan,
        report: (row) => {
          reports.push(row);
          throw new Error("hostile-report");
        },
        mode: "prepare",
      },
    );
    tx.land(S0, () => <span data-slot={S0}>successor</span>);
    await tx.settled;
    expect(() => tx.commit()).not.toThrow();
    flush();

    expectCleanupReport(reports);
    expect(host.textContent).toBe("successor");
    expect(leaving.disposals).toBe(1);
    expect(childOwnerKeys().live).toEqual([]);
  });

  // BUGS #1505: an importer scope's successor can run before its imported scope's in the reveal
  // drain and read that scope's phase-one placeholder. The read is pending, not failed.
  const DATA: SlotId = "app/data.ts#<module-scope>";
  const SYSTEM: SlotId = "app/system.ts#<module-scope>";
  it.each([
    [S0, DATA, SYSTEM],
    [S0, SYSTEM, DATA],
    [SYSTEM, DATA, S0],
    [DATA, SYSTEM, S0],
  ])(
    "reveals an importer scope that reads its imported scope's pending placeholder (land %s, %s, %s)",
    async (...order) => {
      const store = installClientExecution();
      const reports: unknown[] = [];
      const data = (label: string) => () => ({ label });
      const system = () => {
        const { label } = (store._$ref(DATA)({}) as () => { label: string })();
        return { describe: () => `system:${label}` };
      };
      const view = () => {
        const { describe } = (store._$ref(SYSTEM)({}) as () => { describe: () => string })();
        const el = document.createElement("p");
        el.textContent = describe();
        return el;
      };
      store._$define(DATA, data("one"));
      store._$define(SYSTEM, system);
      store._$define(S0, view);
      const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
      flush();
      expect(host.textContent).toBe("system:one");

      const tx = beginPatch(
        { write: [S0, DATA, SYSTEM], add: [], remove: [] },
        { store, report: (diagnostic) => reports.push(diagnostic), mode: "prepare" },
      );
      const bodies = new Map<SlotId, () => unknown>([
        [S0, view],
        [DATA, data("two")],
        [SYSTEM, system],
      ]);
      for (const id of order) tx.land(id, bodies.get(id)!);
      await tx.settled;
      expect(() => tx.commit()).not.toThrow();
      flush();

      expect(reports).toEqual([]);
      expect(host.textContent).toBe("system:two");
    },
  );

  const EXTRA: SlotId = "app/extra.ts#<module-scope>";
  it.each([
    [S0, SYSTEM, EXTRA],
    [SYSTEM, EXTRA, S0],
    [EXTRA, SYSTEM, S0],
  ])(
    "reveals an importer scope whose successor imports an added scope (land %s, %s, %s)",
    async (...order) => {
      const store = installClientExecution();
      const reports: unknown[] = [];
      const oldSystem = () => ({ describe: () => "system:old" });
      const newSystem = () => {
        const { label } = (store._$ref(EXTRA)({}) as () => { label: string })();
        return { describe: () => `system:${label}` };
      };
      const view = () => {
        const { describe } = (store._$ref(SYSTEM)({}) as () => { describe: () => string })();
        const el = document.createElement("p");
        el.textContent = describe();
        return el;
      };
      store._$define(SYSTEM, oldSystem);
      store._$define(S0, view);
      const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
      flush();
      expect(host.textContent).toBe("system:old");

      const tx = beginPatch(
        { write: [S0, SYSTEM], add: [EXTRA], remove: [] },
        { store, report: (diagnostic) => reports.push(diagnostic), mode: "prepare" },
      );
      const bodies = new Map<SlotId, () => unknown>([
        [S0, view],
        [SYSTEM, newSystem],
        [EXTRA, () => ({ label: "extra" })],
      ]);
      for (const id of order) tx.land(id, bodies.get(id)!);
      await tx.settled;
      expect(() => tx.commit()).not.toThrow();
      flush();

      expect(reports).toEqual([]);
      expect(host.textContent).toBe("system:extra");
    },
  );

  it("clears the reveal's scope set when a reveal throws, and a later reveal pulls again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const store = installClientExecution();
    const pulls = vi.spyOn(registryForStore(store), "pullScopes");
    const data = (label: string) => () => ({ label });
    const system = () => {
      const { label } = (store._$ref(DATA)({}) as () => { label: string })();
      return { describe: () => `system:${label}` };
    };
    const view = () => {
      const { describe } = (store._$ref(SYSTEM)({}) as () => { describe: () => string })();
      const el = document.createElement("p");
      el.textContent = describe();
      return el;
    };
    store._$define(DATA, data("one"));
    store._$define(SYSTEM, system);
    store._$define(S0, view);
    const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();

    const failing = beginPatch(
      { write: [S0, DATA, SYSTEM], add: [], remove: [] },
      { store, report: () => undefined, mode: "prepare" },
    );
    failing.land(SYSTEM, () => {
      throw new Error("system-boom");
    });
    failing.land(DATA, data("two"));
    failing.land(S0, view);
    await failing.settled;
    expect(() => failing.commit()).toThrow(ClientExecutionError);
    expect(pulls.mock.calls.at(-1)).toEqual([undefined]);
    flush();
    expect(host.textContent).toBe("system:one");

    const reports: unknown[] = [];
    const later = beginPatch(
      { write: [S0, DATA, SYSTEM], add: [], remove: [] },
      { store, report: (diagnostic) => reports.push(diagnostic), mode: "prepare" },
    );
    later.land(SYSTEM, system);
    later.land(DATA, data("three"));
    later.land(S0, view);
    await later.settled;
    expect(() => later.commit()).not.toThrow();
    expect(pulls.mock.calls.at(-1)).toEqual([undefined]);
    flush();

    expect(reports).toEqual([]);
    expect(host.textContent).toBe("system:three");
  });

  // The rollback drain re-runs the restored view; it must read the restored scopes, not the
  // successors the reveal already evaluated.
  const permutations = <T,>(items: readonly T[]): T[][] =>
    items.length <= 1
      ? [[...items]]
      : items.flatMap((item, i) =>
          permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [
            item,
            ...rest,
          ]),
        );
  it.each(
    permutations([S0, DATA, SYSTEM]).flatMap((write) =>
      permutations([S0, DATA, SYSTEM]).map((order) => [write, order] as const),
    ),
  )("a reveal throw restores every written scope (write %j, land %j)", async (write, order) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const store = installClientExecution();
    const data = (label: string) => () => ({ label });
    const system = () => {
      const { label } = (store._$ref(DATA)({}) as () => { label: string })();
      return { describe: () => `system:${label}` };
    };
    const view = () => {
      const { describe } = (store._$ref(SYSTEM)({}) as () => { describe: () => string })();
      const { label } = (store._$ref(DATA)({}) as () => { label: string })();
      const el = document.createElement("p");
      el.textContent = `${describe()}|${label}`;
      return el;
    };
    store._$define(DATA, data("one"));
    store._$define(SYSTEM, system);
    store._$define(S0, view);
    const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();
    expect(host.textContent).toBe("system:one|one");

    const tx = beginPatch(
      { write, add: [], remove: [] },
      { store, report: () => undefined, mode: "prepare" },
    );
    const bodies = new Map<SlotId, () => unknown>([
      [
        S0,
        () => {
          throw new Error("view-boom");
        },
      ],
      [DATA, data("two")],
      [SYSTEM, system],
    ]);
    for (const id of order) tx.land(id, bodies.get(id)!);
    await tx.settled;
    expect(() => tx.commit()).toThrow(ClientExecutionError);
    flush();

    expect(host.textContent).toBe("system:one|one");
  });

  // A scope that declares a context re-runs on a patch and calls `createContext` again. The
  // provider mounted before the patch must still serve a consumer whose body re-runs, in the
  // reveal and in its rollback.
  const DESK: SlotId = "app/desk.tsx#<module-scope>";
  const PROVIDER: SlotId = "app/desk.tsx#DeskProvider";
  type DeskScope = { readonly Desk: Context<string>; readonly label: string };
  const setupDesk = (store: ReturnType<typeof installClientExecution>, routed = false) => {
    const desk = (label: string) => () => ({ Desk: createContext<string>(), label });
    const readDesk = () => (store._$ref(DESK)({}) as () => DeskScope)();
    const providerAt = (siteId: string) => (props: { children?: unknown }) => {
      const { Desk, label } = readDesk();
      // Compiled JSX places an imported component, a context provider among them, at its site.
      const Provider = store._$at(Desk, site(siteId, PROVIDER), "site") as unknown as Component<{
        value: string;
        children?: unknown;
      }>;
      return createComponent(Provider, {
        value: `desk:${label}`,
        get children() {
          return props.children;
        },
      });
    };
    const provider = providerAt("s9");
    const make = template(`<p></p>`);
    const view = () => {
      const value = useContext(readDesk().Desk);
      const el = make() as HTMLElement;
      insert(el, value);
      return el;
    };
    store._$define(DESK, desk("one"));
    store._$define(PROVIDER, provider);
    store._$define(S0, view);
    // The layout's own sites place the provider and, in its children, the consumer.
    const layout = () =>
      createComponent(
        store._$at(store._$ref(PROVIDER), site("s1", S1), "site") as Component<{
          children?: unknown;
        }>,
        {
          get children() {
            // A Router below the provider mounts its page as a client route level.
            if (routed) {
              const page = store._$ref(S0) as Component;
              return mountRouteLevel(page, "/", () => createComponent(page, {}));
            }
            return createComponent(
              store._$at(store._$ref(S0), site("s2", S1), "site") as Component,
              {},
            );
          },
        },
      );
    store._$define(S1, layout);
    const { host } = mount(() => createComponent(store._$ref(S1) as Component, {}));
    flush();
    expect(host.textContent).toBe("desk:one");
    return { host, desk, provider, providerAt, view, layout };
  };

  // A provider body edit can give its context element another site id, as a compiled body's site
  // numbering does. The body's run claims a new hoisted provider there, and the children it passes
  // through mount again under it at their own chains while the previous provider, which that run's
  // commit releases, still holds them.
  it.each<readonly [readonly SlotId[], boolean]>(
    [[PROVIDER], [DESK, PROVIDER], [PROVIDER, DESK], [DESK, PROVIDER, S0]].flatMap((write) => [
      [write, false] as const,
      [write, true] as const,
    ]),
  )(
    "a provider whose context moves to another site remounts its children (land %j, routed %s)",
    async (write, routed) => {
      const store = installClientExecution();
      const reports: unknown[] = [];
      const { host, desk, providerAt, view } = setupDesk(store, routed);
      const tx = beginPatch(
        { write: [...write], add: [], remove: [] },
        { store, report: (diagnostic) => reports.push(diagnostic), mode: "prepare" },
      );
      const bodies = new Map<SlotId, () => unknown>([
        [DESK, desk("two")],
        [PROVIDER, providerAt("s10") as () => unknown],
        [S0, view],
      ]);
      for (const id of write) tx.land(id, bodies.get(id)!);
      await tx.settled;
      expect(() => tx.commit()).not.toThrow();
      flush();

      expect(reports).toEqual([]);
      expect(host.textContent).toBe(write.includes(DESK) ? "desk:two" : "desk:one");
      expect(host.querySelectorAll("p")).toHaveLength(1);
    },
  );

  // Solid runs a flush by height. A consumer that reads a deep reactive graph sits late in it, so
  // it re-runs after the moved provider mounted its replacement, while the commit has not yet
  // released it: run, it would claim the replacement's hosts and route. The height is set directly:
  // a priming link to a pending nested slot raises it by one level, and the replacement mounts
  // from a node the flush reaches after height 15 here.
  it.each<readonly [readonly SlotId[], boolean]>(
    [
      [PROVIDER, S0],
      [DESK, PROVIDER, S0],
      [S0, PROVIDER],
    ].flatMap((write) => [[write, false] as const, [write, true] as const]),
  )(
    "a consumer late in the flush does not re-run under a provider whose context moved (land %j, routed %s)",
    async (write, routed) => {
      const store = installClientExecution();
      const reports: unknown[] = [];
      const { host, desk, providerAt, view } = setupDesk(store, routed);
      for (const node of registryForStore(store).get(S0)!.live) {
        (node as unknown as { _height: number })._height = 100;
      }
      const tx = beginPatch(
        { write: [...write], add: [], remove: [] },
        { store, report: (diagnostic) => reports.push(diagnostic), mode: "prepare" },
      );
      const bodies = new Map<SlotId, () => unknown>([
        [DESK, desk("two")],
        [PROVIDER, providerAt("s10") as () => unknown],
        [S0, view],
      ]);
      for (const id of write) tx.land(id, bodies.get(id)!);
      await tx.settled;
      expect(() => tx.commit()).not.toThrow();
      flush();

      expect(reports).toEqual([]);
      expect(host.textContent).toBe(write.includes(DESK) ? "desk:two" : "desk:one");
      expect(host.querySelectorAll("p")).toHaveLength(1);
    },
  );

  // BUGS #6617. A provider body that re-runs with its context at the same site and passes another
  // value (a re-run builds new memos for it): Solid's provider and its consumers read the value
  // once, so the page must take the new value from a new provider, not keep the previous run's.
  const editedProvider =
    (store: ReturnType<typeof installClientExecution>) => (props: { children?: unknown }) => {
      const { Desk } = (store._$ref(DESK)({}) as () => DeskScope)();
      const Provider = store._$at(Desk, site("s9", PROVIDER), "site") as unknown as Component<{
        value: string;
        children?: unknown;
      }>;
      return createComponent(Provider, {
        value: "desk:edited",
        get children() {
          return props.children;
        },
      });
    };
  it.each([false, true])(
    "a provider re-run at the same site with another value serves it (routed %s)",
    async (routed) => {
      const store = installClientExecution();
      const reports: unknown[] = [];
      const { host } = setupDesk(store, routed);
      const tx = beginPatch(
        { write: [PROVIDER], add: [], remove: [] },
        { store, report: (diagnostic) => reports.push(diagnostic), mode: "prepare" },
      );
      tx.land(PROVIDER, editedProvider(store) as () => unknown);
      await tx.settled;
      expect(() => tx.commit()).not.toThrow();
      flush();

      expect(reports).toEqual([]);
      expect(host.textContent).toBe("desk:edited");
      expect(host.querySelectorAll("p")).toHaveLength(1);
    },
  );

  it("a failed reveal after a provider's value changed at its site restores the previous value", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const store = installClientExecution();
    const reports: Array<{ readonly params?: { readonly phase?: unknown } }> = [];
    const { host } = setupDesk(store);
    const tx = beginPatch(
      { write: [PROVIDER, S0], add: [], remove: [] },
      { store, report: (diagnostic) => reports.push(diagnostic), mode: "prepare" },
    );
    tx.land(PROVIDER, editedProvider(store) as () => unknown);
    tx.land(S0, () => {
      throw new Error("view-boom");
    });
    await tx.settled;
    expect(() => tx.commit()).toThrow(ClientExecutionError);
    flush();

    expect(reports.map((report) => report.params?.phase)).toEqual(["apply"]);
    expect(host.textContent).toBe("desk:one");
    expect(host.querySelectorAll("p")).toHaveLength(1);
  });

  it("a failed reveal after a provider's context moved restores the provider and its children", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const store = installClientExecution();
    const reports: Array<{ readonly params?: { readonly phase?: unknown } }> = [];
    const { host, providerAt } = setupDesk(store);
    const tx = beginPatch(
      { write: [PROVIDER, S0], add: [], remove: [] },
      { store, report: (diagnostic) => reports.push(diagnostic), mode: "prepare" },
    );
    tx.land(PROVIDER, providerAt("s10") as () => unknown);
    tx.land(S0, () => {
      throw new Error("view-boom");
    });
    await tx.settled;
    expect(() => tx.commit()).toThrow(ClientExecutionError);
    flush();

    expect(reports.map((report) => report.params?.phase)).toEqual(["apply"]);
    expect(host.textContent).toBe("desk:one");
    expect(host.querySelectorAll("p")).toHaveLength(1);
  });

  it.each<readonly [readonly SlotId[], string]>([
    [[DESK, S0], "desk:one"],
    ...permutations([DESK, PROVIDER, S0]).map((write) => [write, "desk:two"] as const),
    ...permutations([DESK, PROVIDER, S0, S1]).map((write) => [write, "desk:two"] as const),
  ])(
    "a re-run consumer reads the context a provider mounted before its scope re-ran (land %j)",
    async (write, shown) => {
      const store = installClientExecution();
      const reports: unknown[] = [];
      const { host, desk, provider, view, layout } = setupDesk(store);
      const tx = beginPatch(
        { write: [...write], add: [], remove: [] },
        { store, report: (diagnostic) => reports.push(diagnostic), mode: "prepare" },
      );
      const bodies = new Map<SlotId, () => unknown>([
        [DESK, desk("two")],
        [PROVIDER, provider as () => unknown],
        [S0, view],
        [S1, layout],
      ]);
      for (const id of write) tx.land(id, bodies.get(id)!);
      await tx.settled;
      expect(() => tx.commit()).not.toThrow();
      flush();

      expect(reports).toEqual([]);
      expect(host.textContent).toBe(shown);
    },
  );

  // A module `let` reaches the scope record through an accessor; its context keeps its id too.
  it("a re-run consumer reads a provider's context through a let binding", async () => {
    const store = installClientExecution();
    const reports: unknown[] = [];
    const { host, view } = setupDesk(store);
    const lets = (label: string) => () => {
      let Desk = createContext<string>();
      return {
        get Desk() {
          return Desk;
        },
        set Desk(value) {
          Desk = value;
        },
        label,
      };
    };
    for (const [write, label] of [
      [[DESK], "two"],
      [[DESK, S0], "three"],
    ] as const) {
      const tx = beginPatch(
        { write: [...write], add: [], remove: [] },
        { store, report: (diagnostic) => reports.push(diagnostic), mode: "prepare" },
      );
      for (const id of write) tx.land(id, id === DESK ? lets(label) : view);
      await tx.settled;
      expect(() => tx.commit()).not.toThrow();
      flush();
    }

    expect(reports).toEqual([]);
    expect(host.querySelectorAll("p")).toHaveLength(1);
  });

  // Two bindings that held one context keep neither id: a copy would give two contexts one id.
  it("a re-run scope gives an aliased context's bindings their own ids", async () => {
    const store = installClientExecution();
    const reports: unknown[] = [];
    setupDesk(store);
    type Aliased = { readonly Desk: Context<string>; readonly Alias: Context<string> };
    const read = () => (store._$ref(DESK)({}) as () => Aliased)();
    const before = read().Desk;
    for (const body of [
      () => {
        const Desk = createContext<string>();
        return { Desk, Alias: Desk, label: "two" };
      },
      () => ({ Desk: createContext<string>(), Alias: createContext<string>(), label: "three" }),
    ]) {
      const tx = beginPatch(
        { write: [DESK], add: [], remove: [] },
        { store, report: (diagnostic) => reports.push(diagnostic), mode: "prepare" },
      );
      tx.land(DESK, body);
      await tx.settled;
      expect(() => tx.commit()).not.toThrow();
      flush();
      if (read().Alias === read().Desk) expect(read().Desk.id).toBe(before.id);
    }

    expect(reports).toEqual([]);
    expect(read().Desk.id).not.toBe(read().Alias.id);
  });

  // A copied id must stay unique: two previous contexts under one new one, or a previous context
  // the new record still holds, leave the new context its own id.
  it("a re-run scope gives a context that replaces two contexts, or a kept one, its own id", async () => {
    const store = installClientExecution();
    const reports: unknown[] = [];
    setupDesk(store);
    type Pair = { readonly Desk: Context<string>; readonly Other: Context<string> };
    const read = () => (store._$ref(DESK)({}) as () => Pair)();
    const patch = async (body: () => unknown) => {
      const tx = beginPatch(
        { write: [DESK], add: [], remove: [] },
        { store, report: (diagnostic) => reports.push(diagnostic), mode: "prepare" },
      );
      tx.land(DESK, body);
      await tx.settled;
      expect(() => tx.commit()).not.toThrow();
      flush();
    };
    await patch(() => ({ Desk: createContext<string>(), Other: createContext<string>() }));
    const ids = [read().Desk.id, read().Other.id];
    await patch(() => {
      const Desk = createContext<string>();
      return { Desk, Other: Desk };
    });
    expect(read().Desk).toBe(read().Other);
    expect(ids).not.toContain(read().Desk.id);

    await patch(() => ({ Desk: createContext<string>(), Other: createContext<string>() }));
    const kept = read().Desk;
    await patch(() => ({ Desk: createContext<string>(), Other: kept }));
    expect(read().Desk.id).not.toBe(kept.id);
    expect(reports).toEqual([]);
  });

  it("a failed reveal's rollback re-runs a consumer of a re-run context scope", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const store = installClientExecution();
    const reports: Array<{ readonly params?: { readonly phase?: unknown } }> = [];
    const { host, desk } = setupDesk(store);
    const tx = beginPatch(
      { write: [DESK, S0], add: [], remove: [] },
      { store, report: (diagnostic) => reports.push(diagnostic), mode: "prepare" },
    );
    tx.land(DESK, desk("two"));
    tx.land(S0, () => {
      throw new Error("view-boom");
    });
    await tx.settled;
    expect(() => tx.commit()).toThrow(ClientExecutionError);
    flush();

    expect(reports.map((report) => report.params?.phase)).toEqual(["apply"]);
    expect(host.textContent).toBe("desk:one");
  });

  // BUGS #1508: a load read asked for an added scope before it existed, so the reveal runs that
  // scope for its effects. It runs after every successor landed, reading their successors.
  const LOADED: SlotId = "app/loaded.ts#<module-scope>";
  const setupAwaited = (store: ReturnType<typeof installClientExecution>) => {
    const view = () => {
      (store._$ref(LOADED, "load")({}) as () => unknown)();
      const { label } = (store._$ref(SYSTEM)({}) as () => { label: string })();
      const el = document.createElement("p");
      el.textContent = label;
      return el;
    };
    store._$define(SYSTEM, () => ({ label: "one" }));
    store._$define(S0, view);
    const { host } = mount(() => createComponent(store._$ref(S0) as Component, {}));
    flush();
    expect(host.textContent).toBe("one");
    expect(registryForStore(store).scopeAwaited(LOADED)).toBe(true);
    return { host, view };
  };

  it.each([
    ...permutations([S0, SYSTEM, LOADED]).map((order) => [[S0, SYSTEM], order] as const),
    ...permutations([SYSTEM, LOADED]).map((order) => [[SYSTEM], order] as const),
  ])(
    "runs an added awaited scope that reads a written scope after landing (write %j, land %j)",
    async (write, order) => {
      const store = installClientExecution();
      const reports: unknown[] = [];
      const { host, view } = setupAwaited(store);
      const seen: string[] = [];
      const tx = beginPatch(
        { write, add: [LOADED], remove: [] },
        { store, report: (diagnostic) => reports.push(diagnostic), mode: "prepare" },
      );
      const bodies = new Map<SlotId, () => unknown>([
        [S0, view],
        [SYSTEM, () => ({ label: "two" })],
        [
          LOADED,
          () => {
            seen.push((store._$ref(SYSTEM)({}) as () => { label: string })().label);
            return {};
          },
        ],
      ]);
      for (const id of order) tx.land(id, bodies.get(id)!);
      await tx.settled;
      expect(() => tx.commit()).not.toThrow();
      flush();

      expect(reports).toEqual([]);
      expect(seen).toEqual(["two"]);
      // An unwritten view does not re-run: it reads its scope untracked.
      expect(host.textContent).toBe(write.includes(S0) ? "two" : "one");
    },
  );

  const LOADED_DATA: SlotId = "app/loaded-data.ts#<module-scope>";
  it.each([
    ...permutations([S0, SYSTEM, LOADED, LOADED_DATA]).map(
      (order) => [[S0, SYSTEM], order] as const,
    ),
    ...permutations([SYSTEM, LOADED, LOADED_DATA]).map((order) => [[SYSTEM], order] as const),
  ])(
    "runs an added awaited scope that reads another added scope (write %j, land %j)",
    async (write, order) => {
      const store = installClientExecution();
      const reports: unknown[] = [];
      const { host, view } = setupAwaited(store);
      const seen: string[] = [];
      const tx = beginPatch(
        { write, add: [LOADED, LOADED_DATA], remove: [] },
        { store, report: (diagnostic) => reports.push(diagnostic), mode: "prepare" },
      );
      const bodies = new Map<SlotId, () => unknown>([
        [S0, view],
        [SYSTEM, () => ({ label: "two" })],
        [
          LOADED,
          () => {
            seen.push((store._$ref(LOADED_DATA)({}) as () => { label: string })().label);
            return {};
          },
        ],
        [LOADED_DATA, () => ({ label: "data" })],
      ]);
      for (const id of order) tx.land(id, bodies.get(id)!);
      await tx.settled;
      expect(() => tx.commit()).not.toThrow();
      flush();

      expect(reports).toEqual([]);
      expect(seen).toEqual(["data"]);
      expect(host.textContent).toBe(write.includes(S0) ? "two" : "one");
    },
  );

  it("fails a reveal whose added awaited scope throws, naming that scope, and rolls back", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const store = installClientExecution();
    const reports: Array<{ readonly params?: unknown }> = [];
    const { host } = setupAwaited(store);
    const tx = beginPatch(
      { write: [SYSTEM], add: [LOADED], remove: [] },
      { store, report: (diagnostic) => reports.push(diagnostic), mode: "prepare" },
    );
    tx.land(LOADED, () => {
      throw new Error("loaded-boom");
    });
    tx.land(SYSTEM, () => ({ label: "two" }));
    await tx.settled;
    let thrown: unknown;
    try {
      tx.commit();
    } catch (error) {
      thrown = error;
    }
    const params = {
      component: "patch-transaction",
      phase: "apply",
      slot: LOADED,
      detail: "Error: loaded-boom",
    };
    expect(thrown).toBeInstanceOf(ClientExecutionError);
    expect((thrown as ClientExecutionError).params).toEqual(params);
    expect(reports.map((report) => report.params)).toEqual([params]);
    flush();

    expect(host.textContent).toBe("one");
    expect(registryForStore(store).has(LOADED)).toBe(false);
  });
});
