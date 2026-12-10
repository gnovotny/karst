// @vitest-environment jsdom
import { describe, expect, test } from "vitest";
import {
  createComponent,
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  Errored,
  flush,
  For,
  latest,
  Loading,
  resetErrorHalt,
  Show,
  type Component,
} from "solid-js";
import { Portal, render } from "@solidjs/web";
import {
  CreateRecordForm,
  Dialog,
  DialogContent,
  DialogTitle,
  ErrorState,
  FilterBar,
} from "@karst/catalog";
import { createErrorBoundary } from "solid-js/internal";
import {
  markAutomaticErrorBoundary,
  markSystemErrorBoundary,
  reportAppCaughtError,
} from "../../src/component-error-handoff";
import {
  anySlotFailing,
  clearFaults,
  ClientExecutionError,
  endServerCodeFault,
  endServerCodeFaults,
  publishReadHostFault,
} from "../../src/image/faults";
import { installClientExecution } from "../../src/image/install";
import {
  installClientExecutionErrorHandler,
  mountingRevisionRoot,
  reportContainedComponentError,
} from "../../src/image/unhandled-error";
import {
  containedFaultCause,
  markComponentCause,
  markManagedQueryFailure,
  markServerAnswer,
  runtimeFaultCause,
  serverCodeFaultCause,
} from "../../src/execution-error";
import { createQueryRuntime, producerFault, queryVersionId } from "@karst/server-operation/query";
import { createFakeQueryHost } from "@karst/server-operation/query/testing/query-host";
import { ManagedResourceRegistry } from "../../src";
import { openManagedQueryRead } from "../../src/image/managed-query-read";
import { beginPatch } from "../../src/image/patch-transaction";
import { resetUnavailableReadsForTest } from "../../src/read-availability";
import type { LoaderDiagnostic } from "../../src/image/patch-loader";

test.each(
  [false, true].flatMap((stream) =>
    ["body", "expression", "effect", "late expression", "late effect"].map((kind) => ({
      stream,
      kind,
    })),
  ),
)(
  "contains an ESM $kind failure (stream=$stream) and heals after a body swap",
  async ({ kind, stream }) => {
    const store = installClientExecution();
    const diagnostics: LoaderDiagnostic[] = [];
    const handler = installClientExecutionErrorHandler({ emit: (d) => diagnostics.push(d) });
    const host = document.createElement("div");
    document.body.append(host);
    const broken = "app/main.tsx#Broken";
    const Broken = store._$ref(broken) as Component;
    const [fail, setFail] = createSignal(!kind.startsWith("late"));
    let dispose = () => {};
    const explode = (): never => {
      throw new Error("broken component");
    };
    store._$define(broken, () => {
      if (kind === "body") explode();
      if (kind.endsWith("effect"))
        createEffect(fail, (value) => {
          if (value) explode();
        });
      return <p>{kind.endsWith("expression") && fail() ? explode() : "before failure"}</p>;
    });
    store._$define("app/main.tsx#App", () => {
      const [count, setCount] = createSignal(0);
      return (
        <section>
          <button onClick={() => setCount(count() + 1)}>{count()}</button>
          {stream ? latest(() => <Broken />) : <Broken />}
        </section>
      );
    });
    try {
      mountingRevisionRoot(() => {
        dispose = render(() => store._$ref("app/main.tsx#App")({}) as Element, host);
        flush();
      });
      if (kind.startsWith("late")) {
        expect(host.querySelector("[data-component-error]")).toBeNull();
        setFail(true);
        flush();
      }
      expect(host.querySelector(`[data-component-error="${broken}"]`)).not.toBeNull();
      expect(diagnostics).toContainEqual(
        expect.objectContaining({
          code: "KST_UNCAUGHT_REACTIVE_ERROR",
          fault: "user",
          repairId: "fix-node-body",
          params: expect.objectContaining({ slot: broken }),
          contained: true,
        }),
      );
      expect(anySlotFailing()).toBe(true);
      const button = host.querySelector("button")!;
      button.click();
      flush();
      expect(button.textContent).toBe("1");
      await Promise.resolve();
      button.click();
      flush();
      expect(button.textContent).toBe("2");
      const patch = beginPatch(
        { write: [broken], add: [], remove: [] },
        { store, report: () => {} },
      );
      let fixedRuns = 0;
      patch.land(broken, () => {
        fixedRuns += 1;
        return <p id="fixed">repaired</p>;
      });
      flush();
      // The landing's retry of shown fallbacks does not run the fixed body a second time.
      for (let tick = 0; tick < 3; tick += 1) await Promise.resolve();
      flush();
      expect(fixedRuns).toBe(1);
      expect(host.querySelector("[data-component-error]")).toBeNull();
      expect(host.querySelector("#fixed")?.textContent).toBe("repaired");
      // An unjoinable frame (no site table here) marks no slot: the fixed run heals the page.
      expect(anySlotFailing()).toBe(false);
      expect(host.querySelector("button")).toBe(button);
      expect(button.textContent).toBe("2");
    } finally {
      dispose();
      store.dispose();
      handler.uninstall();
      host.remove();
      resetErrorHalt();
    }
  },
);

test("an ESM boundary names a failed managed read's runtime cause and a coded user fault, not their own report, and reports a host fault and an unreachable server as their own", () => {
  const diagnostics: LoaderDiagnostic[] = [];
  const handler = installClientExecutionErrorHandler({ emit: (d) => diagnostics.push(d) });
  const slot = "src/board.tsx#Board";
  const failure = producerFault({
    phase: "adapter",
    generation: 1,
    causeCode: "KST_UNCAUGHT_THROW",
    causeMessage: `Error: ${"x".repeat(300)}`,
  });
  try {
    markManagedQueryFailure(failure);
    reportContainedComponentError(slot, failure);
    // A copy no managed read threw reads as any thrown object: its own code and message.
    reportContainedComponentError(slot, { ...failure });
    // A marked user fault (a server function's answer) is the cause itself.
    reportContainedComponentError(
      slot,
      markComponentCause(
        new ClientExecutionError(
          "KST_UNCAUGHT_THROW",
          "Error: boom",
          "user",
          {},
          "inspect-thrown-value",
        ),
      ),
    );
    // A system fault, and an unmarked user fault (one naming its own slot), keep their own report.
    const system = new ClientExecutionError(
      "KST_SERVER_TRANSPORT_UNAVAILABLE",
      "pre-accept refusal",
      "system",
      {
        phase: "pre-accept",
      },
    );
    reportContainedComponentError(slot, system);
    const stale = new ClientExecutionError(
      "KST_STALE_SLOT_READ",
      "removed",
      "user",
      { slot: "a#B" },
      "rebind-node",
    );
    reportContainedComponentError(slot, stale);
    // A managed read the host could not serve is that system fault, with no authoring repair.
    const hostRead = producerFault({
      phase: "adapter",
      generation: 2,
      causeCode: "KST_QUERY_HOST_AUTHORITY_FAILED",
      causeMessage: "no producer",
      causeFault: "system",
    });
    markManagedQueryFailure(hostRead);
    reportContainedComponentError(slot, hostRead);
    // A read the server could not be reached for is that system fault, with its own repair.
    const lostRead = producerFault({
      phase: "adapter",
      generation: 3,
      causeCode: "KST_SERVER_TRANSPORT_UNAVAILABLE",
      causeMessage: "pre-accept refusal",
      causeFault: "system",
    });
    markManagedQueryFailure(lostRead);
    reportContainedComponentError(slot, lostRead);
    expect(diagnostics.map((d) => [d.code, d.repairId, d.params])).toEqual([
      [
        "KST_UNCAUGHT_REACTIVE_ERROR",
        "fix-node-body",
        expect.objectContaining({
          slot,
          causeCode: "KST_UNCAUGHT_THROW",
          causeMessage: `Error: ${"x".repeat(233)}`,
        }),
      ],
      [
        "KST_UNCAUGHT_REACTIVE_ERROR",
        "fix-node-body",
        expect.objectContaining({
          slot,
          causeCode: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
          causeMessage: "authoritative query producer invariant",
        }),
      ],
      [
        "KST_UNCAUGHT_REACTIVE_ERROR",
        "fix-node-body",
        expect.objectContaining({
          slot,
          causeCode: "KST_UNCAUGHT_THROW",
          causeMessage: "Error: boom",
        }),
      ],
      ["KST_SERVER_TRANSPORT_UNAVAILABLE", "report-system-fault", { phase: "pre-accept" }],
      ["KST_STALE_SLOT_READ", "rebind-node", { slot: "a#B" }],
      [
        "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
        "report-system-fault",
        {
          slot,
          phase: "adapter",
          generation: 2,
          causeCode: "KST_QUERY_HOST_AUTHORITY_FAILED",
          causeMessage: "no producer",
        },
      ],
      [
        "KST_SERVER_TRANSPORT_UNAVAILABLE",
        "retry-after",
        { slot, causeMessage: "pre-accept refusal" },
      ],
    ]);
    expect(diagnostics.at(-2)).toMatchObject({ fault: "system", contained: true });
    expect(diagnostics.at(-1)).toMatchObject({ fault: "system", contained: true });
    // Authored code can reach the constructor with a Proxy as params: no trap of it runs here.
    const trap = (): never => {
      throw new Error("trap ran");
    };
    const trapped = new Proxy({}, { ownKeys: trap, getOwnPropertyDescriptor: trap, get: trap });
    const forged = new ClientExecutionError("KST_UNCAUGHT_THROW", "forged", "user", trapped, "x");
    expect(containedFaultCause(forged)).toBeUndefined();
    expect(runtimeFaultCause(forged)).toEqual({
      causeCode: "KST_UNCAUGHT_THROW",
      causeMessage: "forged",
    });
    expect(() => reportContainedComponentError(slot, forged)).not.toThrow();
    expect(diagnostics.at(-1)?.code).toBe("KST_UNCAUGHT_THROW");
  } finally {
    handler.uninstall();
    resetErrorHalt();
  }
});

test("an ESM boundary shows a read the server could not be reached for as a load failure, and Retry renders the component again", () => {
  const store = installClientExecution();
  const diagnostics: LoaderDiagnostic[] = [];
  const handler = installClientExecutionErrorHandler({ emit: (d) => diagnostics.push(d) });
  const host = document.createElement("div");
  document.body.append(host);
  const board = "app/main.tsx#Board";
  // Not a signal: as with a failed read's entry, nothing re-renders the component but a retry.
  let reachable = false;
  const unreachable = (): never => {
    const failure = producerFault({
      phase: "adapter",
      generation: 1,
      causeCode: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
      causeMessage: "answer lost",
      causeFault: "system",
    });
    markManagedQueryFailure(failure);
    throw failure;
  };
  store._$define(board, () => <p id="rows">{reachable ? "rows" : unreachable()}</p>);
  store._$define("app/main.tsx#App", () => <section>{store._$ref(board)({}) as Element}</section>);
  let dispose = () => {};
  try {
    mountingRevisionRoot(() => {
      dispose = render(() => store._$ref("app/main.tsx#App")({}) as Element, host);
      flush();
    });
    const shown = host.querySelector(`[data-read-unavailable="${board}"]`);
    expect(shown?.textContent).toBe("Could not load. Retry");
    expect(host.querySelector("[data-component-error]")).toBeNull();
    expect(diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
        fault: "system",
        repairId: "report-system-fault",
        params: { slot: board, causeMessage: "answer lost" },
        contained: true,
      }),
    ]);
    expect(anySlotFailing()).toBe(true);
    reachable = true;
    flush();
    // Only a retry renders the failed component again.
    expect(host.querySelector("[data-read-unavailable]")).toBe(shown);
    shown!.querySelector("button")!.click();
    flush();
    expect(host.querySelector("[data-read-unavailable]")).toBeNull();
    expect(host.querySelector("#rows")?.textContent).toBe("rows");
    expect(anySlotFailing()).toBe(false);
  } finally {
    dispose();
    store.dispose();
    handler.uninstall();
    host.remove();
    resetErrorHalt();
    resetUnavailableReadsForTest();
  }
});

test("preserves authored inner boundaries and propagates system faults", () => {
  const store = installClientExecution();
  const host = document.createElement("div");
  const system = new ClientExecutionError("KST_SLOT_NOT_DEFINED", "missing slot", "system", {
    slot: "missing",
  });
  let caught: unknown;
  store._$define("app/main.tsx#Inner", () =>
    createErrorBoundary(
      () => {
        throw new Error("authored");
      },
      () => "authored fallback",
    ),
  );
  store._$define("app/main.tsx#System", () => {
    throw system;
  });
  const dispose = render(
    () => (
      <>
        {store._$ref("app/main.tsx#Inner")({}) as Element}
        {createErrorBoundary(
          () => store._$ref("app/main.tsx#System")({}) as Element,
          (error) => {
            caught = error();
            return "system escaped";
          },
        )}
      </>
    ),
    host,
  );
  try {
    flush();
    expect(host.textContent).toBe("authored fallbacksystem escaped");
    expect(caught).toBe(system);
    expect(host.querySelector("[data-component-error]")).toBeNull();
  } finally {
    dispose();
    store.dispose();
    resetErrorHalt();
  }
});

test.each([
  new ReferenceError("module binding"),
  Object.freeze(new Error("module init")),
  "module init",
])(
  "propagates a module initialization failure through nested component boundaries: %s",
  (failure) => {
    const store = installClientExecution();
    const diagnostics: LoaderDiagnostic[] = [];
    const handler = installClientExecutionErrorHandler({
      emit: (diagnostic) => diagnostics.push(diagnostic),
    });
    const host = document.createElement("div");
    const scope = "app/data.ts#<module-scope>";
    const Child = store._$ref("app/main.tsx#Child") as Component;
    let caught: unknown;
    store._$define(scope, () => {
      throw failure;
    });
    store._$define("app/main.tsx#Child", () => {
      const read = store._$ref(scope)({}) as () => unknown;
      read();
      return <p>unreachable</p>;
    });
    store._$define("app/main.tsx#App", () => <Child />);
    const dispose = render(
      () => (
        <>
          {createErrorBoundary(
            () => store._$ref("app/main.tsx#App")({}) as Element,
            (error) => {
              caught = error();
              return "initialization escaped";
            },
          )}
        </>
      ),
      host,
    );
    try {
      flush();
      expect(caught).toBe(failure);
      expect(host.textContent).toBe("initialization escaped");
      expect(host.querySelector("[data-component-error]")).toBeNull();
      expect(diagnostics).toEqual([]);
    } finally {
      dispose();
      store.dispose();
      handler.uninstall();
      resetErrorHalt();
    }
  },
);

test.each([false, true])(
  "contains a primed child's effect without hiding its sibling (late=%s)",
  (late) => {
    const store = installClientExecution();
    const diagnostics: LoaderDiagnostic[] = [];
    const handler = installClientExecutionErrorHandler({
      emit: (diagnostic) => diagnostics.push(diagnostic),
    });
    const host = document.createElement("div");
    document.body.append(host);
    const broken = "app/main.tsx#Broken";
    const Broken = store._$ref(broken) as Component;
    const Bridge = store._$ref("app/main.tsx#Bridge") as Component;
    const [fail, setFail] = createSignal(!late);
    store._$define(broken, () => {
      createEffect(fail, (value) => {
        if (value) throw new Error("broken");
      });
      return <p>broken contents</p>;
    });
    store._$define("app/main.tsx#Bridge", () => {
      const [count, setCount] = createSignal(0);
      return (
        <>
          <button id="bridge-healthy" onClick={() => setCount(count() + 1)}>
            {count()}
          </button>
          <Broken />
        </>
      );
    });
    store._$define("app/main.tsx#App", () => (
      <section>
        {latest(() => (
          <Bridge />
        ))}
      </section>
    ));
    let dispose = () => {};
    try {
      mountingRevisionRoot(() => {
        dispose = render(() => store._$ref("app/main.tsx#App")({}) as Element, host);
        flush();
      });
      if (late) {
        setFail(true);
        flush();
      }
      expect(host.querySelector("#bridge-healthy")).not.toBeNull();
      expect(host.querySelector(`[data-component-error="${broken}"]`)).not.toBeNull();
      expect(diagnostics).toEqual([
        expect.objectContaining({
          code: "KST_UNCAUGHT_REACTIVE_ERROR",
          params: expect.objectContaining({ slot: broken }),
        }),
      ]);
      const button = host.querySelector<HTMLButtonElement>("#bridge-healthy")!;
      button.click();
      flush();
      expect(button.textContent).toBe("1");
      const patch = beginPatch(
        { write: [broken], add: [], remove: [] },
        { store, report: () => {} },
      );
      patch.land(broken, () => <p id="fixed">repaired</p>);
      flush();
      expect(host.querySelector("[data-component-error]")).toBeNull();
      expect(host.querySelector("#fixed")?.textContent).toBe("repaired");
      expect(host.querySelector("#bridge-healthy")).toBe(button);
      expect(button.textContent).toBe("1");
    } finally {
      dispose();
      store.dispose();
      handler.uninstall();
      host.remove();
      resetErrorHalt();
    }
  },
);

// Automatic component boundaries: an enclosing authored Errored takes a child component's render
// error, as in stock Solid. Karst still reports it as the component's boundary would have contained
// it, with its slot, and the slot counts as failing until it runs clean.
const containedReport = (slot: string) =>
  expect.objectContaining({
    code: "KST_UNCAUGHT_REACTIVE_ERROR",
    fault: "user",
    repairId: "fix-node-body",
    params: expect.objectContaining({ slot }),
    contained: true,
  });

test.each(["body", "expression", "effect", "late expression", "late effect"])(
  "hands an ESM %s failure to the enclosing authored Errored, reports it once, and heals after a fixing edit",
  (kind) => {
    const store = installClientExecution();
    const diagnostics: LoaderDiagnostic[] = [];
    const handler = installClientExecutionErrorHandler({ emit: (d) => diagnostics.push(d) });
    const host = document.createElement("div");
    document.body.append(host);
    const broken = "app/main.tsx#Broken";
    const Broken = store._$ref(broken) as Component;
    const failure = new Error("broken component");
    const [fail, setFail] = createSignal(!kind.startsWith("late"));
    const caught: unknown[] = [];
    store._$define(broken, () => {
      if (kind === "body") throw failure;
      if (kind.endsWith("effect"))
        createEffect(fail, (value) => {
          if (value) throw failure;
        });
      return (
        <p>
          {kind.endsWith("expression") && fail()
            ? (() => {
                throw failure;
              })()
            : "before failure"}
        </p>
      );
    });
    store._$define("app/main.tsx#App", () => (
      <section>
        <Errored
          fallback={(error) => {
            caught.push(error());
            return <p id="authored">caught</p>;
          }}
        >
          <Broken />
        </Errored>
      </section>
    ));
    let dispose = () => {};
    try {
      mountingRevisionRoot(() => {
        dispose = render(() => store._$ref("app/main.tsx#App")({}) as Element, host);
        flush();
      });
      if (kind.startsWith("late")) {
        expect(host.querySelector("#authored")).toBeNull();
        setFail(true);
        flush();
      }
      expect(host.querySelector("#authored")).not.toBeNull();
      expect(host.querySelector("[data-component-error]")).toBeNull();
      expect(caught).toEqual([failure]);
      expect(diagnostics).toEqual([containedReport(broken)]);
      expect(anySlotFailing()).toBe(true);
      const patch = beginPatch(
        { write: [broken], add: [], remove: [] },
        { store, report: () => {} },
      );
      patch.land(broken, () => <p id="fixed">repaired</p>);
      flush();
      expect(host.querySelector("#authored")).toBeNull();
      expect(host.querySelector("#fixed")?.textContent).toBe("repaired");
      expect(diagnostics).toEqual([containedReport(broken)]);
      expect(anySlotFailing()).toBe(false);
    } finally {
      dispose();
      store.dispose();
      handler.uninstall();
      host.remove();
      resetErrorHalt();
    }
  },
);

// The catalog's `ErrorState` reads the failures this runtime throws without importing it: a server
// function's coded answer (`throwFault`), a managed read failed on it (`refuseNativeAdapter`) or on a
// lost request, each as Solid hands it to an app `Errored`'s fallback through a memo.
test("an app Errored's ErrorState shows a server function's answer and an unreached read, and no runtime text", () => {
  const answer = (): ClientExecutionError =>
    markComponentCause(
      new ClientExecutionError(
        "KST_UNCAUGHT_THROW",
        "Error: A due date is required for tasks.",
        "user",
        { add: [], remove: [] },
        "inspect-thrown-value",
      ),
    );
  const readFailedOn = (cause: ClientExecutionError): object => {
    const failure = producerFault({
      phase: "adapter",
      generation: 1,
      ...runtimeFaultCause(cause),
      causeFault: cause.fault,
    });
    markManagedQueryFailure(failure);
    return failure;
  };
  const lost = new ClientExecutionError(
    "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
    "server-operation transport failed with an unknown acceptance outcome",
    "system",
    { phase: "outcome-unknown" },
    "report-system-fault",
  );
  const shown = (failure: unknown): string | null | undefined => {
    const host = document.createElement("div");
    let attempts = 0;
    const Rows = () => {
      const rows = createMemo(() => {
        attempts += 1;
        if (attempts === 1) throw failure;
        return "rows";
      });
      return <p id="rows">{rows()}</p>;
    };
    const dispose = render(
      () => (
        <Errored fallback={(error, reset) => <ErrorState error={error()} onRetry={reset} />}>
          <Rows />
        </Errored>
      ),
      host,
    );
    try {
      flush();
      const text = host.querySelector('[data-slot="error-state"]')?.textContent;
      // Try again resets the boundary, which runs the read again.
      host.querySelector("button")!.click();
      flush();
      expect(host.querySelector("#rows")?.textContent).toBe("rows");
      return text;
    } finally {
      dispose();
      resetErrorHalt();
    }
  };
  expect(shown(answer())).toBe("Something went wrong.A due date is required for tasks.Try again");
  expect(shown(readFailedOn(answer()))).toBe(
    "Something went wrong.A due date is required for tasks.Try again",
  );
  expect(shown(lost)).toBe("Something went wrong.Could not reach the server.Try again");
  expect(shown(readFailedOn(lost))).toBe(
    "Something went wrong.Could not reach the server.Try again",
  );
  // A read whose host could not serve it, and a code fault, show the title alone.
  const hostFault = producerFault({
    phase: "adapter",
    generation: 1,
    causeCode: "KST_QUERY_HOST_AUTHORITY_FAILED",
    causeMessage: "no producer",
    causeFault: "system",
  });
  markManagedQueryFailure(hostFault);
  expect(shown(hostFault)).toBe("Something went wrong.Try again");
  expect(shown(new TypeError("Cannot read properties of undefined"))).toBe(
    "Something went wrong.Try again",
  );
});

test("an authored Errored's reset re-runs the ESM component that threw, and its clean run ends the slot's failure", () => {
  const store = installClientExecution();
  const diagnostics: LoaderDiagnostic[] = [];
  const handler = installClientExecutionErrorHandler({ emit: (d) => diagnostics.push(d) });
  const host = document.createElement("div");
  const Broken = store._$ref("app/main.tsx#Broken") as Component;
  let attempts = 0;
  let reset = () => {};
  store._$define("app/main.tsx#Broken", () => {
    attempts += 1;
    if (attempts === 1) throw new Error("first attempt");
    return <p id="retried">attempt {attempts}</p>;
  });
  store._$define("app/main.tsx#App", () => (
    <Errored
      fallback={(_error, again) => {
        reset = again;
        return <p id="authored">caught</p>;
      }}
    >
      <Broken />
    </Errored>
  ));
  let dispose = () => {};
  try {
    mountingRevisionRoot(() => {
      dispose = render(() => store._$ref("app/main.tsx#App")({}) as Element, host);
      flush();
    });
    expect(host.querySelector("#authored")).not.toBeNull();
    expect(diagnostics).toEqual([containedReport("app/main.tsx#Broken")]);
    expect(anySlotFailing()).toBe(true);
    reset();
    flush();
    expect(attempts).toBe(2);
    expect(host.querySelector("#authored")).toBeNull();
    expect(host.querySelector("#retried")?.textContent).toBe("attempt 2");
    expect(diagnostics).toHaveLength(1);
    expect(anySlotFailing()).toBe(false);
  } finally {
    dispose();
    store.dispose();
    handler.uninstall();
    resetErrorHalt();
  }
});

test.each([true, false])(
  "the nearest authored Errored takes an ESM error across component boundaries (inner=%s)",
  (inner) => {
    const store = installClientExecution();
    const diagnostics: LoaderDiagnostic[] = [];
    const handler = installClientExecutionErrorHandler({ emit: (d) => diagnostics.push(d) });
    const host = document.createElement("div");
    const Broken = store._$ref("app/main.tsx#Broken") as Component;
    const Middle = store._$ref("app/main.tsx#Middle") as Component;
    store._$define("app/main.tsx#Broken", () => {
      throw new Error("broken");
    });
    store._$define("app/main.tsx#Middle", () =>
      inner ? (
        <div>
          <Errored fallback={<p id="inner">inner</p>}>
            <Broken />
          </Errored>
        </div>
      ) : (
        <div>
          <Broken />
        </div>
      ),
    );
    store._$define("app/main.tsx#App", () => (
      <Errored fallback={<p id="outer">outer</p>}>
        <Middle />
      </Errored>
    ));
    let dispose = () => {};
    try {
      mountingRevisionRoot(() => {
        dispose = render(() => store._$ref("app/main.tsx#App")({}) as Element, host);
        flush();
      });
      expect(host.querySelector("#inner") !== null).toBe(inner);
      expect(host.querySelector("#outer") !== null).toBe(!inner);
      expect(host.querySelector("[data-component-error]")).toBeNull();
      // The component that threw, not one its error passed on the way.
      expect(diagnostics).toEqual([containedReport("app/main.tsx#Broken")]);
    } finally {
      dispose();
      store.dispose();
      handler.uninstall();
      resetErrorHalt();
    }
  },
);

// A system boundary between what threw and the component that renders it (a program instance's view
// root under an app component) ends the search: a program's fault is not the app component's.
type BoundaryRecord = Parameters<typeof reportAppCaughtError>[1];
const boundaryRecord = (parent: object | null, type = 2) =>
  ({ _type: type, _parent: parent }) as unknown as BoundaryRecord;

test("an app boundary's catch below a system boundary reports nothing for the component above it", () => {
  const reported: unknown[] = [];
  const component = boundaryRecord(null);
  markAutomaticErrorBoundary(component!, (error) => reported.push(error) > 0);
  const programRoot = boundaryRecord(component);
  markSystemErrorBoundary(programRoot!);
  const loading = boundaryRecord(programRoot, 1);
  const programErrored = boundaryRecord(loading);
  // The reader's component does not report what a system boundary stopped either.
  reportAppCaughtError({}, programErrored, component, new Error("program fault"));
  expect(reported).toEqual([]);
  const appErrored = boundaryRecord(component);
  const fault = new Error("component fault");
  reportAppCaughtError({}, appErrored, null, fault);
  expect(reported).toEqual([fault]);
});

// A catch a component's report declines (a managed read's, a halt) does not use up the failure: a
// later catch that reports it still does.
test("a declined app-caught error is still reported by a later catch", () => {
  const reported: unknown[] = [];
  let declines = true;
  const component = boundaryRecord(null);
  markAutomaticErrorBoundary(component!, (error) => !declines && reported.push(error) > 0);
  const thrower = {};
  const fault = new Error("component fault");
  reportAppCaughtError(thrower, component, null, fault);
  expect(reported).toEqual([]);
  declines = false;
  reportAppCaughtError(thrower, component, null, fault);
  reportAppCaughtError(thrower, component, null, fault);
  expect(reported).toEqual([fault]);
});

// The kernel collects an error once per reader that saw it: three readers of one failing memo, one
// report, as the component's own fallback would give.
test.each(["mount", "late", "under Loading"])(
  "an authored Errored that collects one error from several readers reports it once (%s)",
  (kind) => {
    const store = installClientExecution();
    const diagnostics: LoaderDiagnostic[] = [];
    const handler = installClientExecutionErrorHandler({ emit: (d) => diagnostics.push(d) });
    const host = document.createElement("div");
    const broken = "app/main.tsx#Broken";
    const Broken = store._$ref(broken) as Component;
    const [fail, setFail] = createSignal(kind !== "late");
    store._$define(broken, () => {
      const value = createMemo(() => {
        if (fail()) throw new Error("broken memo");
        return "ok";
      });
      return (
        <div>
          <p>{value()}</p>
          <p>{value()}</p>
          <span>{value()}</span>
        </div>
      );
    });
    store._$define("app/main.tsx#App", () => (
      <Errored fallback={<p id="authored">caught</p>}>
        {kind === "under Loading" ? (
          <Loading fallback={<i />}>
            <Broken />
          </Loading>
        ) : (
          <Broken />
        )}
      </Errored>
    ));
    let dispose = () => {};
    try {
      mountingRevisionRoot(() => {
        dispose = render(() => store._$ref("app/main.tsx#App")({}) as Element, host);
        flush();
      });
      if (kind === "late") {
        setFail(true);
        flush();
      }
      expect(host.querySelector("#authored")).not.toBeNull();
      expect(diagnostics).toEqual([containedReport(broken)]);
    } finally {
      dispose();
      store.dispose();
      handler.uninstall();
      resetErrorHalt();
    }
  },
);

// A thrown primitive has no identity of its own: one failed run several readers see is still one
// report.
test("an authored Errored that collects a thrown string from several readers reports it once", () => {
  const store = installClientExecution();
  const diagnostics: LoaderDiagnostic[] = [];
  const handler = installClientExecutionErrorHandler({ emit: (d) => diagnostics.push(d) });
  const host = document.createElement("div");
  const broken = "app/main.tsx#Broken";
  const Broken = store._$ref(broken) as Component;
  store._$define(broken, () => {
    const value = createMemo((): string => {
      // oxlint-disable-next-line no-throw-literal -- the case under test
      throw "broken memo";
    });
    return (
      <div>
        <p>{value()}</p>
        <p>{value()}</p>
        <span>{value()}</span>
      </div>
    );
  });
  store._$define("app/main.tsx#App", () => (
    <Errored fallback={<p id="authored">caught</p>}>
      <Broken />
    </Errored>
  ));
  let dispose = () => {};
  try {
    mountingRevisionRoot(() => {
      dispose = render(() => store._$ref("app/main.tsx#App")({}) as Element, host);
      flush();
    });
    expect(host.querySelector("#authored")).not.toBeNull();
    expect(diagnostics).toEqual([containedReport(broken)]);
  } finally {
    dispose();
    store.dispose();
    handler.uninstall();
    resetErrorHalt();
  }
});

// State created outside every component (a module's `createRoot`, as module-scope state is) has no
// component boundary above it: the component that read it reports, as its own fallback would.
test("a memo outside every component that fails under an app Errored reports the component that read it", () => {
  const store = installClientExecution();
  const diagnostics: LoaderDiagnostic[] = [];
  const handler = installClientExecutionErrorHandler({ emit: (d) => diagnostics.push(d) });
  const host = document.createElement("div");
  const child = "app/main.tsx#Child";
  const [fail, setFail] = createSignal(false);
  let disposeState = () => {};
  const shared = createRoot((dispose) => {
    disposeState = dispose;
    return createMemo(() => {
      if (fail()) throw new Error("module state failed");
      return "ok";
    });
  });
  store._$define(child, () => <p>{shared()}</p>);
  store._$define("app/main.tsx#App", () => (
    <Errored fallback={<p id="authored">caught</p>}>{store._$ref(child)({}) as Element}</Errored>
  ));
  let dispose = () => {};
  try {
    mountingRevisionRoot(() => {
      dispose = render(() => store._$ref("app/main.tsx#App")({}) as Element, host);
      flush();
    });
    setFail(true);
    flush();
    expect(host.querySelector("#authored")).not.toBeNull();
    expect(diagnostics).toEqual([containedReport(child)]);
    expect(anySlotFailing()).toBe(true);
  } finally {
    dispose();
    disposeState();
    store.dispose();
    handler.uninstall();
    resetErrorHalt();
  }
});

// A reveal that breaks code an app Errored catches fails and rolls back, as one whose component
// shows Karst's fallback does: a caught error does not let a broken revision commit.
test.each(["a package's Errored around a callback", "an authored Errored inside the component"])(
  "a prepared reveal that breaks code under %s fails and keeps last-good",
  async (kind) => {
    const store = installClientExecution();
    const diagnostics: LoaderDiagnostic[] = [];
    const handler = installClientExecutionErrorHandler({ emit: (d) => diagnostics.push(d) });
    const host = document.createElement("div");
    const page = "app/main.tsx#Page";
    const Panel = (props: { readonly row: () => Element }) => (
      <Errored fallback={<p id="panel">Something went wrong.</p>}>{props.row()}</Errored>
    );
    const body = (row: () => Element) => () =>
      kind.startsWith("a package's") ? (
        <section>
          {createComponent(
            store._$at(
              Panel as Component,
              { id: "s1", nfId: "n-s1", decl: page, span: [1, 0, 9, 0] },
              "site",
            ) as Component<{ row: () => Element }>,
            { row },
          )}
        </section>
      ) : (
        <section>
          <Errored fallback={<p id="panel">Something went wrong.</p>}>{row()}</Errored>
        </section>
      );
    store._$define(
      page,
      body(() => (<p id="row">last-good</p>) as Element),
    );
    let dispose = () => {};
    try {
      mountingRevisionRoot(() => {
        dispose = render(() => store._$ref(page)({}) as Element, host);
        flush();
      });
      expect(host.querySelector("#row")?.textContent).toBe("last-good");
      const tx = beginPatch(
        { write: [page], add: [], remove: [] },
        { store, report: () => undefined, mode: "prepare" },
      );
      tx.land(
        page,
        body(() => {
          throw new Error("row callback failed");
        }),
      );
      await tx.settled;
      expect(() => tx.commit()).toThrow(
        expect.objectContaining({ code: "KST_ACTIVATION_TRANSACTION_FAILED" }),
      );
      flush();
      expect(host.querySelector("#panel")).toBeNull();
      expect(host.querySelector("#row")?.textContent).toBe("last-good");
    } finally {
      dispose();
      store.dispose();
      handler.uninstall();
      resetErrorHalt();
    }
  },
);

// A package's Errored (a catalog component's) around authored code the component passed it: no
// component boundary lies between, so the component that rendered the package reports it.
test("a package-rendered Errored around a component's render callback reports the component's fault", () => {
  const store = installClientExecution();
  const diagnostics: LoaderDiagnostic[] = [];
  const handler = installClientExecutionErrorHandler({ emit: (d) => diagnostics.push(d) });
  const host = document.createElement("div");
  const page = "app/main.tsx#Page";
  // Stands in for a catalog component: not a slot, placed as the authored emit places one.
  const Panel = (props: { readonly row: () => Element }) => (
    <Errored fallback={<p id="panel">Something went wrong.</p>}>{props.row()}</Errored>
  );
  store._$define(page, () => (
    <section>
      {createComponent(
        store._$at(
          Panel as Component,
          { id: "s1", nfId: "n-s1", decl: page, span: [1, 0, 9, 0] },
          "site",
        ) as Component<{ row: () => Element }>,
        {
          row: () => {
            throw new Error("row callback failed");
          },
        },
      )}
    </section>
  ));
  let dispose = () => {};
  try {
    mountingRevisionRoot(() => {
      dispose = render(() => store._$ref(page)({}) as Element, host);
      flush();
    });
    expect(host.querySelector("#panel")).not.toBeNull();
    expect(host.querySelector("[data-component-error]")).toBeNull();
    expect(diagnostics).toEqual([containedReport(page)]);
    expect(anySlotFailing()).toBe(true);
  } finally {
    dispose();
    store.dispose();
    handler.uninstall();
    resetErrorHalt();
  }
});

// A catalog component's option load fails under the component's own Errored, which shows
// ErrorState: a code fault in the loader the page passed is still reported for the page, as stage
// 1 reports a package's Errored around a component's code.
describe.each(["FilterBar", "CreateRecordForm"])(
  "a %s option load its own Errored catches",
  (kind) => {
    const mountOptions = (
      loadOptions: () => Promise<readonly { value: string; label: string }[]>,
    ) => {
      const store = installClientExecution();
      const diagnostics: LoaderDiagnostic[] = [];
      const handler = installClientExecutionErrorHandler({ emit: (d) => diagnostics.push(d) });
      const host = document.createElement("div");
      const page = "app/main.tsx#Page";
      // Placed as the authored emit places a catalog component: not a slot.
      const placed = (component: unknown) =>
        store._$at(
          component as Component,
          { id: "s1", nfId: "n-s1", decl: page, span: [1, 0, 9, 0] },
          "site",
        ) as Component<Record<string, unknown>>;
      store._$define(page, () => (
        <section>
          {kind === "FilterBar"
            ? createComponent(placed(FilterBar), {
                fields: [
                  { name: "projectId", label: "Project", kind: "relationship", loadOptions },
                ],
                onChange: () => undefined,
              })
            : createComponent(placed(CreateRecordForm), {
                fields: [
                  {
                    name: "projectId",
                    label: "Project",
                    input: "relationship",
                    required: false,
                    loadOptions,
                  },
                ],
                dialog: false,
                run: async () => undefined,
              })}
        </section>
      ));
      let dispose = () => {};
      mountingRevisionRoot(() => {
        dispose = render(() => store._$ref(page)({}) as Element, host);
        flush();
      });
      return {
        host,
        diagnostics,
        page,
        close: () => {
          dispose();
          store.dispose();
          handler.uninstall();
          resetErrorHalt();
        },
      };
    };
    const settled = async (host: HTMLElement) => {
      for (let i = 0; i < 20 && host.querySelector('[data-slot="error-state"]') === null; i += 1) {
        await new Promise((done) => setTimeout(done, 0));
        flush();
      }
      expect(host.querySelector('[data-slot="error-state"]')).not.toBeNull();
    };

    test("a code fault in the loader is reported for the page", async () => {
      const m = mountOptions(async () => {
        throw new TypeError("options.map is not a function");
      });
      try {
        await settled(m.host);
        expect(m.diagnostics).toEqual([containedReport(m.page)]);
        expect(anySlotFailing()).toBe(true);
      } finally {
        m.close();
      }
    });
  },
);

// A managed read's failure is the read's: a user fault (a server function's answer) the app's
// Errored catches reports nothing, and a host fault the read published is not published again.
test.each(["user", "system"])(
  "an authored Errored that catches a managed read's %s fault adds no report of its own",
  (fault) => {
    const store = installClientExecution();
    const diagnostics: LoaderDiagnostic[] = [];
    const handler = installClientExecutionErrorHandler({ emit: (d) => diagnostics.push(d) });
    const host = document.createElement("div");
    const board = "app/main.tsx#Board";
    const failure = producerFault({
      phase: "adapter",
      generation: 1,
      causeCode: fault === "user" ? "KST_UNCAUGHT_THROW" : "KST_QUERY_HOST_AUTHORITY_FAILED",
      causeMessage: fault === "user" ? "Error: no such menu" : "no producer",
      ...(fault === "system" ? { causeFault: "system" as const } : {}),
    });
    markManagedQueryFailure(failure);
    // As the read does when it fails on a host fault.
    if (fault === "system") publishReadHostFault(failure, board, {});
    store._$define(board, () => {
      throw failure;
    });
    store._$define("app/main.tsx#App", () => (
      <Errored fallback={<p id="authored">caught</p>}>{store._$ref(board)({}) as Element}</Errored>
    ));
    let dispose = () => {};
    try {
      mountingRevisionRoot(() => {
        dispose = render(() => store._$ref("app/main.tsx#App")({}) as Element, host);
        flush();
      });
      expect(host.querySelector("#authored")).not.toBeNull();
      expect(diagnostics.map((d) => d.code)).toEqual(
        fault === "user" ? [] : ["KST_QUERY_PRODUCER_INVARIANT_BROKEN"],
      );
    } finally {
      dispose();
      store.dispose();
      handler.uninstall();
      resetErrorHalt();
    }
  },
);

// A server code fault is not an answer the server function's author wrote: the reading component
// reports it, under an app `Errored` too, once per query until the query answers or code lands.
describe("a managed read whose server function's code failed", () => {
  const board = "app/main.tsx#Board";
  const DURABILITY = "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN";
  const INTERPRETED = "KST_INTERPRETED_FORM_UNSUPPORTED";
  /**
   * The read's failure, as `refuseNativeAdapter` builds it for the query named `query` from the
   * server function's answer, which `throwCoded` marks; `forged`: a value authored code built.
   */
  const crashed = (
    query = "stats",
    cause: readonly [fault: "user" | "system", code: string, phase?: string] = [
      "system",
      DURABILITY,
      "handler",
    ],
    forged = false,
  ): object => {
    const [causeFault, causeCode, phase] = cause;
    const built = new ClientExecutionError(
      causeCode,
      "durable invocation system invariant",
      causeFault,
      phase === undefined ? {} : { phase },
      "report-system-fault",
    );
    const answer = forged ? built : markServerAnswer(built);
    const failure = producerFault({
      phase: "adapter",
      generation: 1,
      causeCode,
      causeMessage: "durable invocation system invariant",
      causeFault,
      ...serverCodeFaultCause(answer, query),
    });
    markManagedQueryFailure(failure);
    return failure;
  };
  const report = (causeCode: string, query = "stats") =>
    expect.objectContaining({
      code: "KST_UNCAUGHT_REACTIVE_ERROR",
      fault: "user",
      repairId: "fix-node-body",
      params: expect.objectContaining({
        slot: board,
        causeCode,
        causeMessage: `query "${query}": the server function this query calls failed, not this component`,
      }),
      contained: true,
    });
  /** Board throws `next()` at each run, under App's `Errored`; `again` resets that boundary. */
  const mounted = (next: () => unknown) => {
    const store = installClientExecution();
    const diagnostics: LoaderDiagnostic[] = [];
    const handler = installClientExecutionErrorHandler({ emit: (d) => diagnostics.push(d) });
    const host = document.createElement("div");
    let reset = () => {};
    store._$define(board, () => {
      const thrown = next();
      if (thrown !== undefined) throw thrown;
      return <p id="rows">rows</p>;
    });
    store._$define("app/main.tsx#App", () => (
      <Errored
        fallback={(_error, retry) => {
          reset = retry;
          return <p id="authored">caught</p>;
        }}
      >
        {store._$ref(board)({}) as Element}
      </Errored>
    ));
    let dispose = () => {};
    mountingRevisionRoot(() => {
      dispose = render(() => store._$ref("app/main.tsx#App")({}) as Element, host);
      flush();
    });
    return {
      host,
      diagnostics,
      again: () => {
        reset();
        flush();
      },
      close: () => {
        dispose();
        store.dispose();
        handler.uninstall();
        resetErrorHalt();
      },
    };
  };

  test("an authored Errored's catch reports it for the reader once, and again after the query answered", () => {
    let runs = 0;
    const m = mounted(() => {
      runs += 1;
      return crashed();
    });
    try {
      expect(m.host.querySelector("#authored")).not.toBeNull();
      expect(m.host.querySelector("[data-component-error]")).toBeNull();
      expect(m.diagnostics).toEqual([report(DURABILITY)]);
      expect(anySlotFailing()).toBe(true);
      // Each retry runs the reader again; its read fails the same way.
      for (let retry = 0; retry < 10; retry += 1) m.again();
      expect(runs).toBe(11);
      expect(m.diagnostics).toHaveLength(1);
      expect(anySlotFailing()).toBe(true);
      // As a read of the query does when it answers.
      endServerCodeFault(() => "stats");
      m.again();
      expect(m.diagnostics).toEqual([report(DURABILITY), report(DURABILITY)]);
      // Nothing the server holds is in a report: the fixed text and the name the page's code gave.
      expect(JSON.stringify(m.diagnostics)).not.toMatch(/durable invocation|handler/u);
    } finally {
      m.close();
    }
  });

  test("another query's crash, and another kind of crash, are each reported", () => {
    const failures = [
      crashed("stats"),
      crashed("orders"),
      crashed("stats", ["user", INTERPRETED]),
      crashed("orders"),
    ];
    let run = 0;
    const m = mounted(() => failures[run++]);
    try {
      for (let retry = 1; retry < failures.length; retry += 1) m.again();
      expect(m.diagnostics).toEqual([
        report(DURABILITY, "stats"),
        report(DURABILITY, "orders"),
        report(INTERPRETED, "stats"),
      ]);
    } finally {
      m.close();
    }
  });

  test("a clean run of the reader ends the slot's failure", () => {
    let fail = true;
    const m = mounted(() => (fail ? crashed() : undefined));
    try {
      expect(anySlotFailing()).toBe(true);
      fail = false;
      m.again();
      expect(m.host.querySelector("#rows")).not.toBeNull();
      expect(anySlotFailing()).toBe(false);
    } finally {
      m.close();
    }
  });

  test.each([
    ["a durability fault of another phase", ["system", DURABILITY, "settle"], false],
    ["a durability fault that names no phase", ["system", DURABILITY], false],
    ["a deliberate throw", ["user", "KST_UNCAUGHT_THROW"], false],
    ["an access refusal", ["user", "KST_ACCESS_RULE_DENIED"], false],
    // Only an answer the runtime built is a server's: authored code can build the same error.
    ["a value authored code built as the handler fault", ["system", DURABILITY, "handler"], true],
  ] as const)("an authored Errored's catch of %s reports nothing", (_name, cause, forged) => {
    const m = mounted(() => crashed("stats", cause, forged));
    try {
      expect(m.host.querySelector("#authored")).not.toBeNull();
      m.again();
      expect(m.diagnostics).toEqual([]);
    } finally {
      m.close();
    }
  });

  test("the component's own boundary reports it once per query, and a successor's reveal starts anew", () => {
    const diagnostics: LoaderDiagnostic[] = [];
    const handler = installClientExecutionErrorHandler({ emit: (d) => diagnostics.push(d) });
    try {
      clearFaults();
      reportContainedComponentError(board, crashed());
      reportContainedComponentError(board, crashed());
      // Solid's wrapper of a failed computation's read holds the failure as its own `cause`.
      reportContainedComponentError(board, Object.assign(new Error("read"), { cause: crashed() }));
      expect(diagnostics).toEqual([report(DURABILITY)]);
      expect(anySlotFailing()).toBe(true);
      // Another component that reads the query reports its own failure.
      reportContainedComponentError("app/main.tsx#Totals", crashed());
      expect(diagnostics).toHaveLength(2);
      endServerCodeFaults();
      reportContainedComponentError(board, crashed());
      expect(diagnostics).toHaveLength(3);
      // A failure outside the class is reported at each failed run, as before.
      const refused = crashed("stats", ["system", DURABILITY, "settle"]);
      reportContainedComponentError(board, refused);
      reportContainedComponentError(board, refused);
      expect(diagnostics.slice(3).map((d) => d.params)).toEqual([
        expect.objectContaining({ causeMessage: "durable invocation system invariant" }),
        expect.objectContaining({ causeMessage: "durable invocation system invariant" }),
      ]);
    } finally {
      clearFaults();
      handler.uninstall();
      resetErrorHalt();
    }
  });

  // A refresh keeps its entry's value. Its server code fault fails the ESM reader under App's
  // `Errored` as a first load does; a failed refresh of another cause keeps the value.
  test("a refresh whose server function's code fails fails the reader under an authored Errored", () => {
    const query = createFakeQueryHost();
    const read = openManagedQueryRead<readonly string[]>({
      owner: "Board@app",
      occurrence: "stats",
      runtime: createQueryRuntime({ producer: query.producer }),
      resources: new ManagedResourceRegistry(),
    });
    read.occurrence.select({
      contract: Object.freeze({
        versionId: queryVersionId("stats.v1"),
        arguments: Object.freeze({ elements: Object.freeze([]) }),
        result: Object.freeze({ kind: "array" as const, element: { kind: "string" as const } }),
      }),
      arguments: Object.freeze([]),
      scope: query.mintScope(),
    });
    const publish = (event: object) => {
      const record = query.producer.records().at(-1)!;
      record.sink.publish({ ...event, generation: record.request.generation } as never);
    };
    publish({
      type: "snapshot",
      authority: "server-committed",
      completeness: "complete",
      value: Object.freeze(["rows"]),
    });
    const store = installClientExecution();
    const diagnostics: LoaderDiagnostic[] = [];
    const handler = installClientExecutionErrorHandler({ emit: (d) => diagnostics.push(d) });
    const host = document.createElement("div");
    store._$define(board, () => <p id="rows">{(read() as readonly string[]).join()}</p>);
    store._$define("app/main.tsx#App", () => (
      <Errored fallback={<p id="authored">caught</p>}>{store._$ref(board)({}) as Element}</Errored>
    ));
    let dispose = () => {};
    try {
      mountingRevisionRoot(() => {
        dispose = render(() => store._$ref("app/main.tsx#App")({}) as Element, host);
        flush();
      });
      expect(host.textContent).toBe("rows");
      read.occurrence.refetch();
      publish({ type: "failure", failure: crashed("stats", ["system", DURABILITY, "settle"]) });
      flush();
      expect(read.occurrence.state().status).toBe("stale");
      expect(host.textContent).toBe("rows");
      expect(diagnostics).toEqual([]);
      read.occurrence.refetch();
      publish({ type: "failure", failure: crashed() });
      flush();
      expect(host.querySelector("#authored")).not.toBeNull();
      expect(diagnostics).toEqual([report(DURABILITY)]);
      expect(anySlotFailing()).toBe(true);
    } finally {
      dispose();
      read.dispose();
      store.dispose();
      handler.uninstall();
      resetErrorHalt();
    }
  });

  // The first failure of an episode may arrive wrapped: the one report names the read's cause, not
  // the wrapper's message.
  test("a failure that first arrives as Solid's wrapper is reported by the read's cause", () => {
    const diagnostics: LoaderDiagnostic[] = [];
    const handler = installClientExecutionErrorHandler({ emit: (d) => diagnostics.push(d) });
    try {
      clearFaults();
      reportContainedComponentError(board, Object.assign(new Error("read"), { cause: crashed() }));
      reportContainedComponentError(board, crashed());
      expect(diagnostics).toEqual([report(DURABILITY)]);
    } finally {
      clearFaults();
      handler.uninstall();
      resetErrorHalt();
    }
  });
});

// A component the kernel keeps under its fallback stays mounted for in-place recovery; what it
// portalled out of the boundary's subtree (a modal) is behind the fallback too, so it leaves the
// screen with the swap and returns live when the content does.
test.each(["in place", "fixing edit"])(
  "a contained component's portalled modal leaves the screen with its fallback and returns live on recovery (%s)",
  async (recovery) => {
    const store = installClientExecution();
    const diagnostics: LoaderDiagnostic[] = [];
    const handler = installClientExecutionErrorHandler({ emit: (d) => diagnostics.push(d) });
    const host = document.createElement("div");
    const modals = document.createElement("div");
    document.body.append(host, modals);
    const broken = "app/main.tsx#Broken";
    const Broken = store._$ref(broken) as Component;
    const [fail, setFail] = createSignal(false);
    const [tick, setTick] = createSignal(0);
    const modalBody = (label: string) => (
      <Portal mount={modals}>
        <p id="modal">
          {label} {tick()}
        </p>
      </Portal>
    );
    store._$define(broken, () => (
      <>
        {modalBody("open")}
        <p>
          {fail()
            ? (() => {
                throw new Error("broken component");
              })()
            : "fine"}
        </p>
      </>
    ));
    store._$define("app/main.tsx#App", () => (
      <section>
        <Broken />
      </section>
    ));
    const settled = async () => {
      flush();
      for (let turn = 0; turn < 3; turn += 1) await Promise.resolve();
      flush();
    };
    let dispose = () => {};
    try {
      mountingRevisionRoot(() => {
        dispose = render(() => store._$ref("app/main.tsx#App")({}) as Element, host);
        flush();
      });
      expect(modals.textContent).toBe("open 0");
      setFail(true);
      await settled();
      expect(host.querySelector(`[data-component-error="${broken}"]`)).not.toBeNull();
      expect(diagnostics).toHaveLength(1);
      expect(modals.querySelector("#modal")).toBeNull();
      setTick(1);
      await settled();
      expect(modals.querySelector("#modal")).toBeNull();
      if (recovery === "in place") {
        setFail(false);
        await settled();
        expect(modals.textContent).toBe("open 1");
      } else {
        const patch = beginPatch(
          { write: [broken], add: [], remove: [] },
          { store, report: () => {} },
        );
        patch.land(broken, () => modalBody("fixed"));
        await settled();
        expect(modals.textContent).toBe("fixed 1");
      }
      expect(host.querySelector("[data-component-error]")).toBeNull();
      expect(modals.querySelectorAll("#modal")).toHaveLength(1);
      setTick(2);
      await settled();
      expect(modals.textContent).toBe(recovery === "in place" ? "open 2" : "fixed 2");
      dispose();
      dispose = () => {};
      expect(modals.childNodes).toHaveLength(0);
    } finally {
      dispose();
      store.dispose();
      handler.uninstall();
      host.remove();
      modals.remove();
      resetErrorHalt();
    }
  },
);

// BUGS #1610: an open modal Dialog writes outside its region (`pointer-events: none` on the body,
// `aria-hidden` on everything else). Behind an error fallback its effects are withdrawn, so the
// fallback is usable, and they run again at the recovery, so the dialog is a modal again. "in
// place": the component's own boundary heals when the throw stops; "reset": an authored Errored.
test.each(["in place", "reset"])(
  "a failed component's open modal Dialog leaves the page usable behind its fallback and is modal again on recovery (%s)",
  async (recovery) => {
    const store = installClientExecution();
    const handler = installClientExecutionErrorHandler({ emit: () => {} });
    const host = document.createElement("div");
    document.body.append(host);
    const broken = "app/main.tsx#Broken";
    const Broken = store._$ref(broken) as Component;
    const [fail, setFail] = createSignal(false);
    let reset = () => {};
    // The authored emit: each catalog component is hoisted into a detached root (`child-owner.ts`).
    const at = (component: unknown, id: string) =>
      store._$at(
        component as Component,
        { id, nfId: `n-${id}`, decl: broken, span: [1, 0, 9, 0] },
        "site",
      ) as Component;
    store._$define(broken, () => (
      <>
        {createComponent(at(Dialog, "s1"), {
          open: true,
          get children() {
            return createComponent(at(DialogContent, "s2"), {
              get children() {
                return createComponent(at(DialogTitle, "s3"), { children: "Question" });
              },
            });
          },
        })}
        <p>
          {fail()
            ? (() => {
                throw new Error("broken component");
              })()
            : "fine"}
        </p>
      </>
    ));
    store._$define("app/main.tsx#App", () =>
      recovery === "reset" ? (
        <Errored
          fallback={(_error, again) => {
            reset = again;
            return <button data-component-error>Try again</button>;
          }}
        >
          <Broken />
        </Errored>
      ) : (
        <section>
          <Broken />
        </section>
      ),
    );
    const settled = async () => {
      for (let round = 0; round < 3; round += 1) {
        flush();
        await new Promise((done) => setTimeout(done, 0));
      }
      flush();
    };
    const modal = () => ({
      dialog: document.querySelector('[role="dialog"]') !== null,
      bodyPointerEvents: document.body.style.pointerEvents,
      hidden: [...document.querySelectorAll('[aria-hidden="true"]')].length,
      hostHidden: host.getAttribute("aria-hidden") === "true",
    });
    let dispose = () => {};
    try {
      mountingRevisionRoot(() => {
        dispose = render(() => store._$ref("app/main.tsx#App")({}) as Element, host);
        flush();
      });
      await settled();
      expect(modal()).toMatchObject({ dialog: true, bodyPointerEvents: "none", hostHidden: true });
      setFail(true);
      await settled();
      expect(host.querySelector("[data-component-error]")).not.toBeNull();
      expect(modal()).toEqual({
        dialog: false,
        bodyPointerEvents: "",
        hidden: 0,
        hostHidden: false,
      });
      setFail(false);
      if (recovery === "reset") reset();
      await settled();
      expect(host.querySelector("[data-component-error]")).toBeNull();
      expect(modal()).toMatchObject({ dialog: true, bodyPointerEvents: "none", hostHidden: true });
      dispose();
      dispose = () => {};
      await settled();
      expect(modal()).toEqual({
        dialog: false,
        bodyPointerEvents: "",
        hidden: 0,
        hostHidden: false,
      });
    } finally {
      dispose();
      store.dispose();
      handler.uninstall();
      host.remove();
      resetErrorHalt();
    }
  },
);

// A keyed Show retry disposes the failed Errored and reclaims the hoisted Dialog under the new one:
// the effects the old boundary withdrew run again, and its Portal region comes back. A native list
// row is a detached root too: an effect in it behind the fallback is withdrawn and re-run.
test.each(["keyed retry", "list row"])(
  "a write outside the region from a hoisted Dialog or a list row goes behind the fallback and returns (%s)",
  async (mode) => {
    const store = installClientExecution();
    const handler = installClientExecutionErrorHandler({ emit: () => {} });
    const host = document.createElement("div");
    document.body.append(host);
    const app = "app/main.tsx#App";
    // The attempt that throws: a retry's new attempt does not.
    const [failAt, setFailAt] = createSignal(0);
    const [attempt, setAttempt] = createSignal(1);
    let built = 0;
    const CountedDialog = (props: object) => {
      built += 1;
      return (Dialog as (props: object) => unknown)(props);
    };
    const at = (component: unknown, id: string, kind: "site" | "show" | "for" = "site") =>
      store._$at(
        component as Component,
        { id, nfId: `n-${id}`, decl: app, span: [1, 0, 9, 0] },
        kind,
      ) as Component;
    const failing = (current: number) => (
      <p>
        {failAt() === current
          ? (() => {
              throw new Error("broken component");
            })()
          : "fine"}
      </p>
    );
    const dialog = () =>
      createComponent(at(CountedDialog, "s1"), {
        open: true,
        get children() {
          return createComponent(at(DialogContent, "s2"), {
            get children() {
              return createComponent(at(DialogTitle, "s3"), { children: "Question" });
            },
          });
        },
      });
    const row = () =>
      createComponent(at(For, "s5", "for"), {
        each: ["a"],
        children: () => {
          createEffect(
            () => "on",
            (value) => {
              document.body.dataset.row = value;
              return () => delete document.body.dataset.row;
            },
          );
          return <span>row</span>;
        },
      });
    store._$define(app, () => (
      <Show when={attempt()} keyed>
        {(current: number) => (
          <Errored fallback={<button data-component-error>Try again</button>}>
            {mode === "list row" ? row() : dialog()}
            {failing(current)}
          </Errored>
        )}
      </Show>
    ));
    const settled = async () => {
      for (let round = 0; round < 3; round += 1) {
        flush();
        await new Promise((done) => setTimeout(done, 0));
      }
      flush();
    };
    const outside = () =>
      mode !== "list row"
        ? document.body.style.pointerEvents === "none" &&
          host.getAttribute("aria-hidden") === "true"
        : document.body.dataset.row === "on";
    let dispose = () => {};
    try {
      mountingRevisionRoot(() => {
        dispose = render(() => store._$ref(app)({}) as Element, host);
        flush();
      });
      await settled();
      expect(outside()).toBe(true);
      setFailAt(1);
      await settled();
      expect(host.querySelector("[data-component-error]")).not.toBeNull();
      expect(outside()).toBe(false);
      if (mode === "list row") setFailAt(0);
      else setAttempt(2);
      await settled();
      expect(host.querySelector("[data-component-error]")).toBeNull();
      expect(outside()).toBe(true);
      expect(document.querySelector('[role="dialog"]') !== null).toBe(mode !== "list row");
      expect(built).toBe(mode === "list row" ? 0 : 1);
      dispose();
      dispose = () => {};
      await settled();
      expect(outside()).toBe(false);
    } finally {
      dispose();
      store.dispose();
      handler.uninstall();
      host.remove();
      document.body.style.pointerEvents = "";
      delete document.body.dataset.row;
      resetErrorHalt();
    }
  },
);

describe("a Portal behind a shown fallback", () => {
  const settled = async (): Promise<void> => {
    flush();
    for (let turn = 0; turn < 3; turn += 1) await Promise.resolve();
    flush();
  };
  /** Mounts `App` beside a modal host it portals into. */
  function mounted(App: (modals: HTMLElement) => unknown) {
    const host = document.createElement("div");
    const modals = document.createElement("div");
    document.body.append(host, modals);
    let disposed = false;
    const disposeRoot = render(() => App(modals) as Element, host);
    return {
      host,
      modals,
      ids: () => [...modals.querySelectorAll("[id]")].map((element) => element.id),
      dispose: () => {
        if (disposed) return;
        disposed = true;
        disposeRoot();
      },
      remove: () => {
        host.remove();
        modals.remove();
        resetErrorHalt();
      },
    };
  }
  const thrower = (fail: () => boolean) => (
    <p>
      {fail()
        ? (() => {
            throw new Error("broken component");
          })()
        : "fine"}
    </p>
  );

  test("keeps sibling and nested regions in their order when they return", async () => {
    const [fail, setFail] = createSignal(false);
    let reset = () => {};
    const page = mounted((modals) => (
      <Errored
        fallback={(_error, again) => {
          reset = again;
          return <p id="fallback">caught</p>;
        }}
      >
        <Portal mount={modals}>
          <p id="a">a</p>
        </Portal>
        <Portal mount={modals}>
          <section id="dialog">
            <Portal mount={modals}>
              <p id="popover">popover</p>
            </Portal>
          </section>
        </Portal>
        <Portal mount={modals}>
          <p id="c">c</p>
        </Portal>
        {thrower(fail)}
      </Errored>
    ));
    try {
      await settled();
      const order = page.ids();
      const nodes = page.modals.childNodes.length;
      expect(order).toEqual(["a", "dialog", "popover", "c"]);
      setFail(true);
      await settled();
      expect(page.host.querySelector("#fallback")).not.toBeNull();
      expect(page.ids()).toEqual([]);
      setFail(false);
      reset();
      await settled();
      expect(page.host.querySelector("#fallback")).toBeNull();
      expect(page.ids()).toEqual(order);
      // No place-keeping node is left behind.
      expect(page.modals.childNodes.length).toBe(nodes);
    } finally {
      page.dispose();
      page.remove();
    }
  });

  test("gives focus back to the element inside the region that had it", async () => {
    const [fail, setFail] = createSignal(false);
    let reset = () => {};
    const page = mounted((modals) => (
      <Errored
        fallback={(_error, again) => {
          reset = again;
          return <p id="fallback">caught</p>;
        }}
      >
        <Portal mount={modals}>
          <button id="confirm">Confirm</button>
        </Portal>
        {thrower(fail)}
      </Errored>
    ));
    try {
      await settled();
      const confirm = page.modals.querySelector<HTMLButtonElement>("#confirm")!;
      confirm.focus();
      expect(document.activeElement).toBe(confirm);
      setFail(true);
      await settled();
      expect(confirm.isConnected).toBe(false);
      expect(document.activeElement).toBe(document.body);
      setFail(false);
      reset();
      await settled();
      expect(confirm.isConnected).toBe(true);
      expect(document.activeElement).toBe(confirm);
    } finally {
      page.dispose();
      page.remove();
    }
  });

  test("leaves with an Errored inside a Loading and returns at its reset", async () => {
    const [fail, setFail] = createSignal(false);
    let reset = () => {};
    const page = mounted((modals) => (
      <Loading fallback={<p id="loading">loading</p>}>
        <Errored
          fallback={(_error, again) => {
            reset = again;
            return <p id="fallback">caught</p>;
          }}
        >
          <Portal mount={modals}>
            <p id="modal">modal</p>
          </Portal>
          {thrower(fail)}
        </Errored>
      </Loading>
    ));
    try {
      await settled();
      expect(page.ids()).toEqual(["modal"]);
      setFail(true);
      await settled();
      expect(page.host.querySelector("#fallback")).not.toBeNull();
      expect(page.ids()).toEqual([]);
      setFail(false);
      reset();
      await settled();
      expect(page.host.querySelector("#fallback")).toBeNull();
      expect(page.ids()).toEqual(["modal"]);
    } finally {
      page.dispose();
      page.remove();
    }
  });

  test("is removed by a disposal while it is off its mount", async () => {
    const [fail, setFail] = createSignal(false);
    const page = mounted((modals) => (
      <Errored fallback={<p id="fallback">caught</p>}>
        <Portal mount={modals}>
          <p id="modal">modal</p>
        </Portal>
        {thrower(fail)}
      </Errored>
    ));
    try {
      await settled();
      setFail(true);
      await settled();
      expect(page.ids()).toEqual([]);
      page.dispose();
      await settled();
      expect(page.modals.childNodes).toHaveLength(0);
      expect(page.host.childNodes).toHaveLength(0);
    } finally {
      page.dispose();
      page.remove();
    }
  });

  // BUGS #1611: a re-armed Loading's swap to its fallback is staged in the hold of the frame its
  // `on` source changed in; the screen shows it at that hold's commit, and so must the Portal.
  test("leaves at the commit of a fallback swap a hold staged, and returns at the reveal", async () => {
    const [id, setId] = createSignal(1);
    const pending: Record<"shell" | "detail", (() => void)[]> = { shell: [], detail: [] };
    const ask = (which: "shell" | "detail", value: number) =>
      new Promise<string>((done) => pending[which].push(() => done(`${which} ${value}`)));
    const land = (which: "shell" | "detail") => pending[which].shift()!();
    const page = mounted((modals) => {
      const shell = createMemo(() => ask("shell", id()));
      const detail = createMemo(() => ask("detail", id()));
      return (
        <>
          <p id="shell">{shell()}</p>
          <Loading on={id()} fallback={<p id="loading">loading</p>}>
            <Portal mount={modals}>
              <p id="modal">{detail()}</p>
            </Portal>
          </Loading>
        </>
      );
    });
    try {
      await settled();
      land("shell");
      land("detail");
      await settled();
      expect(page.ids()).toEqual(["modal"]);
      setId(2);
      await settled();
      // The shell holds the frame: the swap is staged, the content still on screen.
      expect(page.host.querySelector("#loading")).toBeNull();
      expect(page.ids()).toEqual(["modal"]);
      land("shell");
      await settled();
      expect(page.host.querySelector("#shell")!.textContent).toBe("shell 2");
      expect(page.host.querySelector("#loading")).not.toBeNull();
      expect(page.ids()).toEqual([]);
      land("detail");
      await settled();
      expect(page.host.querySelector("#loading")).toBeNull();
      expect(page.ids()).toEqual(["modal"]);
      expect(page.modals.textContent).toBe("detail 2");
    } finally {
      page.dispose();
      page.remove();
    }
  });

  test("mounts once when a Loading's initial load reveals it", async () => {
    let resolve!: (value: string) => void;
    const label = new Promise<string>((done) => (resolve = done));
    const page = mounted((modals) => {
      const text = createMemo(() => label);
      return (
        <Loading fallback={<p id="loading">loading</p>}>
          <Portal mount={modals}>
            <p id="modal">{text()}</p>
          </Portal>
        </Loading>
      );
    });
    try {
      await settled();
      expect(page.host.querySelector("#loading")).not.toBeNull();
      expect(page.ids()).toEqual([]);
      resolve("loaded");
      await settled();
      expect(page.host.querySelector("#loading")).toBeNull();
      expect(page.ids()).toEqual(["modal"]);
      expect(page.modals.textContent).toBe("loaded");
    } finally {
      page.dispose();
      page.remove();
    }
  });
});
