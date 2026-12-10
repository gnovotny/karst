// @vitest-environment jsdom
import { action } from "@solidjs/router";
import { expect, test } from "vitest";
import { createInvocationTransportPort, type InvocationTransportPort } from "@karst/client-runtime";

import { createAdmittedServerOperationRuntime } from "../../src/image/admitted-server-operation.js";
import { managedActionIdentities } from "./server-identities-fixture";

const binding = Object.freeze({
  actionProjectionId: "action:delivery",
  declarationSiteId: "decl:delivery",
  callableKey: "key:delivery",
});
const router = { navigatorFactory: () => undefined, submissions: [() => [], () => undefined] };

/** A runtime with single-flight installed that records which path accepted and settled. */
function installedRuntime(direct = false, answersDirectly = false) {
  const requests: unknown[] = [];
  let invocation = 0;
  const accept: NonNullable<InvocationTransportPort["acceptServerReference"]> = async (request) => {
    requests.push(request);
    const invocationId = `inv:delivery:${++invocation}` as never;
    return {
      ok: true,
      invocationId,
      settlement: Promise.resolve({ status: "succeeded", invocationId, result: "saved" }),
    } as never;
  };
  const runtime = createAdmittedServerOperationRuntime(
    createInvocationTransportPort(async () => {
      throw new Error("declaration transport must not run");
    }, accept),
    { identities: managedActionIdentities(binding, "ref:delivery") },
  );
  const flight: string[] = [];
  runtime.installManagedSingleFlight({
    answersDirectly: () => answersDirectly,
    acceptInvocation: (input) => {
      flight.push(`accept:${input.actionId}`);
      return input.accept();
    },
    settleSucceeded: (input) => {
      flight.push(`settle:${input.actionId}`);
      return direct
        ? undefined
        : input.ledger.settleSucceeded(input.submissionId, input.invocationId, input.result);
    },
  });
  const dispatches: unknown[] = [];
  const deliveries: unknown[] = [];
  runtime.installManagedDispatch((event) => {
    dispatches.push(event.actionProjectionId);
    deliveries.push(event.delivery);
  });
  return { runtime, requests, flight, dispatches, deliveries };
}

test("a managed binding accepts and settles through installed single-flight", async () => {
  const { runtime, flight, dispatches } = installedRuntime();
  try {
    const managed = action(runtime.bindManagedAction(binding), "managed");
    await expect(managed.apply({ r: router }, ["value"])).resolves.toBe("saved");
    expect(dispatches).toEqual([binding.actionProjectionId]);
    expect(flight).toEqual([
      `accept:${binding.actionProjectionId}`,
      `settle:${binding.actionProjectionId}`,
    ]);
  } finally {
    runtime.retire();
  }
});

// A routeless document, or an interpreted read no row classifies (`managedQueryViewAnswersDirectly`).
test("a managed binding takes a direct answer while the installation answers directly", async () => {
  const { runtime, requests, flight, deliveries } = installedRuntime(false, true);
  try {
    const managed = action(runtime.bindManagedAction(binding), "managed");
    await expect(managed.apply({ r: router }, ["value"])).resolves.toBe("saved");
    expect(requests).toHaveLength(1);
    expect(flight).toEqual([]);
    // Optimism hears the direct answer: no selection will report flight data for it.
    expect(deliveries).toEqual(["direct"]);
  } finally {
    runtime.retire();
  }
});

// A single-flight call answered without flight data (its collection failed after commit).
test("a single-flight settlement that declines settles the call as a direct one", async () => {
  const { runtime, flight } = installedRuntime(true);
  try {
    const managed = action(runtime.bindManagedAction(binding), "managed");
    await expect(managed.apply({ r: router }, ["value"])).resolves.toBe("saved");
    expect(flight).toEqual([
      `accept:${binding.actionProjectionId}`,
      `settle:${binding.actionProjectionId}`,
    ]);
    expect(
      runtime.managedActionLedger.all({
        actionId: binding.actionProjectionId,
        instanceKey: { chain: ["native-router-action", binding.actionProjectionId] },
        mode: "exact",
      }),
    ).toEqual([expect.objectContaining({ status: "succeeded", result: "saved" })]);
  } finally {
    runtime.retire();
  }
});

test("a managed binding refuses a delivery member", () => {
  const { runtime } = installedRuntime();
  try {
    expect(() => runtime.bindManagedAction({ ...binding, delivery: "direct" })).toThrow();
  } finally {
    runtime.retire();
  }
});

test("a broken invariant the single-flight setup reports reaches the page's diagnostics", () => {
  const diagnostics: unknown[] = [];
  const runtime = createAdmittedServerOperationRuntime(
    createInvocationTransportPort(async () => {
      throw new Error("no call runs");
    }),
    {
      identities: managedActionIdentities(binding, "ref:delivery"),
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    },
  );
  try {
    runtime.reportInvariant("single-flight-capture");
    expect(diagnostics).toEqual([
      {
        code: "KST_SERVER_OPERATION_RUNTIME_INVARIANT_BROKEN",
        fault: "system",
        message: "owner-bound invocation runtime invariant",
        params: { phase: "single-flight-capture" },
        repair: { id: "report-system-fault", params: { phase: "single-flight-capture" } },
      },
    ]);
  } finally {
    runtime.retire();
  }
});
