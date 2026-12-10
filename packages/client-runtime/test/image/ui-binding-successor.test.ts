import { describe, expect, test, vi } from "vitest";
import { asReleaseImageId, type RuntimeSignalPlanV1 } from "@karst/atlas";
import { createInvocationTransportPort } from "@karst/client-runtime";

import { createPatchLoader } from "../../src/image/patch-loader";
import { createAdmittedServerOperationRuntime } from "../../src/image/admitted-server-operation";
import { installClientExecutionErrorHandler } from "../../src/image/unhandled-error";
import { installClientExecution } from "../../src/image/install";
import {
  assertRetainedNativeRouterQueryBindings,
  nativeRouterQueryBinderFor,
} from "../../src/image/managed-query-read";
import { createServerIdentityCell } from "../../src/image/server-identities";
import { callableIdentities } from "./server-identities-fixture";

const a = asReleaseImageId(`b3:${"a".repeat(32)}`);
const b = asReleaseImageId(`b3:${"b".repeat(32)}`);
const plan = (imageId: typeof a, predecessorImageId: typeof a | null) =>
  ({ imageId, predecessorImageId }) as RuntimeSignalPlanV1;
const action = Object.freeze({
  actionProjectionId: "save",
  declarationSiteId: "site",
  serverReferenceId: "ref",
});
const table = callableIdentities({ "key:save": "ref" }, { actions: [action] });

function loader(options: { queryCommitThrows?: boolean } = {}) {
  const calls: string[] = [];
  const successors: unknown[] = [];
  const owner = createPatchLoader({
    initialImageId: a,
    libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== "library",
    initialSignalPlan: plan(a, null),
    moduleBroker: {
      importServed: async () => {
        throw new Error("unexpected import");
      },
    },
    report: vi.fn(),
    installErrorHandler: (() => ({ uninstall() {} })) as typeof installClientExecutionErrorHandler,
    // The program client supersession signal: before any successor binding lands.
    onRevealStart(successor) {
      calls.push("reveal-start");
      successors.push(successor);
    },
    beginManagedActionSuccessorBindings(identities) {
      expect(identities).toBe(table);
      calls.push("action-prepare");
      return {
        bind: () => {
          throw new Error("unexpected bind");
        },
        commit() {
          calls.push("action-commit");
        },
        abort() {
          calls.push("action-abort");
        },
      };
    },
    assertNativeQuerySuccessorBindings(identities) {
      expect(identities).toBe(table);
    },
    beginNativeRouterQueryBindings(predecessor, successor, affected) {
      expect([predecessor, successor]).toEqual([a, b]);
      expect([...affected]).toEqual([]);
      calls.push("query-prepare");
      return {
        binderFor: () => {
          throw new Error("unexpected query bind");
        },
        touchedSlots: new Set(),
        commit() {
          calls.push("query-commit");
          if (options.queryCommitThrows) throw new Error("query failed");
        },
        abort() {
          calls.push("query-abort");
        },
      };
    },
  });
  return { owner, calls, successors };
}

describe("binding-only island successor", () => {
  test("abort leaves A and commit rotates image and query bindings without loading a body", () => {
    const { owner, calls, successors } = loader();
    const candidate = {
      predecessorImageId: a,
      successorImageId: b,
      signalPlan: plan(b, a),
      identities: table,
    };
    owner.prepareBindingOnlySuccessor(candidate).abort();
    expect(owner.installedImageId).toBe(a);
    expect(owner.installedSignalPlan?.imageId).toBe(a);
    expect(calls).toEqual(["action-prepare", "query-prepare", "query-abort", "action-abort"]);
    expect(owner.revealGeneration).toBe(0);
    owner.prepareBindingOnlySuccessor(candidate).commit();
    expect(owner.installedImageId).toBe(b);
    expect(owner.installedSignalPlan?.imageId).toBe(b);
    expect(owner.revealGeneration).toBe(1);
    expect(calls.slice(-5)).toEqual([
      "action-prepare",
      "query-prepare",
      "reveal-start",
      "action-commit",
      "query-commit",
    ]);
    // A binding-only successor changes no slot body.
    expect(successors).toEqual([{ imageId: b, generation: 1, changedSlots: new Set() }]);
    expect(() => owner.prepareBindingOnlySuccessor(candidate)).toThrow(/inapplicable/);
    owner.dispose();
  });

  test("a failed query commit rolls action staging back and retains A", () => {
    const { owner, calls } = loader({ queryCommitThrows: true });
    const prepared = owner.prepareBindingOnlySuccessor({
      predecessorImageId: a,
      successorImageId: b,
      signalPlan: plan(b, a),
      identities: table,
    });
    expect(() => prepared.commit()).toThrow("query failed");
    expect(owner.installedImageId).toBe(a);
    expect(calls.slice(-4)).toEqual([
      "action-commit",
      "query-commit",
      "query-abort",
      "action-abort",
    ]);
    owner.dispose();
  });

  test("retained managed closures accept a changed B reference and refuse a changed source key", () => {
    const runtime = createAdmittedServerOperationRuntime(
      createInvocationTransportPort(
        async () => {
          throw new Error("unexpected invoke");
        },
        async () => {
          throw new Error("unexpected reference");
        },
      ),
      { identities: table },
    );
    runtime.bindManagedAction({
      actionProjectionId: "save",
      declarationSiteId: "site",
      callableKey: "key:save",
    });
    runtime.bind({ callableKey: "key:save" });
    runtime.beginManagedActionSuccessorBindings(table).abort();
    // A body edit: the action's and its callable's reference ids move together.
    runtime
      .beginManagedActionSuccessorBindings(
        callableIdentities(
          { "key:save": "ref-b" },
          { actions: [{ ...action, serverReferenceId: "ref-b" }] },
        ),
      )
      .abort();
    // Source keys: a moved declaration site, an action calling another callable, a missing
    // action, and a bound callable key B does not serve.
    for (const next of [
      callableIdentities(
        { "key:save": "ref" },
        { actions: [{ ...action, declarationSiteId: "x" }] },
      ),
      callableIdentities(
        { "key:save": "ref", "key:other": "ref-other" },
        { actions: [{ ...action, serverReferenceId: "ref-other" }] },
      ),
      callableIdentities({ "key:save": "ref" }),
      callableIdentities({ "key:other": "ref" }, { actions: [action] }),
    ]) {
      expect(() => runtime.beginManagedActionSuccessorBindings(next)).toThrow(
        /KST_SERVER_TRANSPORT_UNAVAILABLE/,
      );
    }
    runtime.retire();
  });

  test("a bind or call without a server identity table refuses as a delivery defect (KST_CLIENT_REVISION_DELIVERY_REFUSED)", async () => {
    const accept = vi.fn();
    const runtime = createAdmittedServerOperationRuntime(
      createInvocationTransportPort(async () => {
        throw new Error("unexpected invoke");
      }, accept),
    );
    expect(() => runtime.bind({ callableKey: "key:save" })).toThrow(
      expect.objectContaining({
        code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
        fault: "system",
        params: { kind: "shape" },
      }),
    );
    expect(() =>
      runtime.bindManagedAction({
        actionProjectionId: "save",
        declarationSiteId: "site",
        callableKey: "key:save",
      }),
    ).toThrow(expect.objectContaining({ code: "KST_CLIENT_REVISION_DELIVERY_REFUSED" }));
    runtime.identities.replace(table);
    const call = runtime.bind({ callableKey: "key:save" }) as unknown as () => Promise<unknown>;
    // The table goes away (a successor release without one): the call refuses pre-accept and
    // sends nothing.
    runtime.identities.replace(undefined);
    await expect(call()).rejects.toThrow(/KST_SERVER_TRANSPORT_UNAVAILABLE/);
    expect(accept).not.toHaveBeenCalled();
    runtime.retire();
  });

  test("retained query adapters accept a changed B version and reference, and refuse a changed source key", () => {
    const query = {
      ownerSlot: "app.tsx#query",
      querySiteId: "query-site",
      queryId: "items",
      sourceCallableKey: "key:items",
      routerKey: "items",
      arguments: { elements: [] },
      result: { kind: "string" },
    };
    const row = {
      queryId: query.queryId,
      queryVersion: "items-v1",
      declarationId: query.querySiteId,
      sourceServerReferenceId: "ref-a",
      routerKey: query.routerKey,
    };
    const tableA = callableIdentities({ "key:items": "ref-a" }, { queries: [row] });
    const client = installClientExecution(undefined, {
      releaseImageId: a,
      identities: createServerIdentityCell(tableA),
    });
    nativeRouterQueryBinderFor(client, () => async () => "value")(query);
    try {
      expect(() => assertRetainedNativeRouterQueryBindings(client, tableA)).not.toThrow();
      // A body edit: B serves the same source keys at another version and reference.
      expect(() =>
        assertRetainedNativeRouterQueryBindings(
          client,
          callableIdentities(
            { "key:items": "ref-b" },
            { queries: [{ ...row, queryVersion: "items-v2", sourceServerReferenceId: "ref-b" }] },
          ),
        ),
      ).not.toThrow();
      for (const next of [
        callableIdentities({ "key:items": "ref-a" }),
        callableIdentities({ "key:items": "ref-a" }, { queries: [{ ...row, routerKey: "other" }] }),
        callableIdentities(
          { "key:items": "ref-a" },
          { queries: [{ ...row, declarationId: "other-site" }] },
        ),
        // The query's source is another callable.
        callableIdentities(
          { "key:items": "ref-a", "key:other": "ref-other" },
          { queries: [{ ...row, sourceServerReferenceId: "ref-other" }] },
        ),
      ]) {
        expect(() => assertRetainedNativeRouterQueryBindings(client, next)).toThrow(
          /KST_QUERY_CAPABILITY_INVALID/,
        );
      }
    } finally {
      client.dispose();
    }
  });
});
