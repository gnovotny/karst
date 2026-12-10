// Store continuity through the real source normalizer/compiler/certifier/plan and the production
// origin port and installer. The source bodies here call the emitted port form directly so the
// assertion can observe the successor store on its first read.
import { afterEach, describe, expect, it } from "vitest";
import { createRoot, createSignal, createStore, flush } from "solid-js";

import { coldPlan, join, revision } from "../../authoring/test/runtime-signal-plan-harness";
import { forItemLink } from "@karst/atlas";
import {
  installClientExecution,
  type ClientExecutionContext,
} from "../../client-runtime/src/image/install";
import { beginSignalContinuityAttempt } from "../../client-runtime/src/image/signal-continuity-install";
import { installChain } from "../../client-runtime/src/image/chain";
import type { SlotId } from "@karst/atlas";

const SLOT = "app/main.tsx#App" as SlotId;
const source = (shape = "{ items: string[] }", label = "before") => `
import { createStore } from "solid-js";
export default function App() {
  const [state, setState] = createStore<${shape}>({ items: []${shape.includes("added") ? ", added: 0" : ""} });
  return <p>${label}: {state.items.length}</p>;
}`;

let client: ClientExecutionContext | undefined;
const disposers: Array<() => void> = [];
afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  client?.dispose();
  client = undefined;
  flush();
});

function origin<T>(slot: SlotId, id: string, pair: T): T {
  if (client === undefined) throw new Error("client missing");
  return client._$origin(slot, id, pair);
}

describe("store continuity on derived plans", () => {
  it("keeps a writable todo store on the successor's first read", async () => {
    const previous = await revision(source(), 0, "1");
    const current = await revision(source("{ items: string[] }", "after"), 1, "2");
    const joined = await join(previous, current);
    const priorOrigin = coldPlan(previous).origins.find((row) => row.declarationSlot === SLOT)!;
    const nextOrigin = joined.plan.origins.find((row) => row.declarationSlot === SLOT)!;
    expect(nextOrigin.predecessor).toMatchObject({ kind: "preserved" });
    client = installClientExecution();
    let setSource!: (fn: (draft: { items: string[] }) => void) => void;
    let disposeSource!: () => void;
    createRoot((dispose) => {
      disposeSource = dispose;
      const [, setter] = origin(SLOT, priorOrigin.originId, createStore({ items: [] as string[] }));
      setSource = setter;
    });
    disposers.push(disposeSource);
    setSource((draft) => {
      draft.items.push("one", "two", "three");
    });
    flush();
    const attempt = beginSignalContinuityAttempt({
      store: client,
      plan: joined.plan,
      applicationPlan: joined.applicationPlan,
      rerunSlots: new Set([SLOT]),
    });
    let firstRead = "";
    let setTarget!: (fn: (draft: { items: string[] }) => void) => void;
    let target!: { readonly items: readonly string[] };
    let disposeTarget!: () => void;
    createRoot((dispose) => {
      disposeTarget = dispose;
      [target, setTarget] = origin(
        SLOT,
        nextOrigin.originId,
        createStore({ items: [] as string[] }),
      );
      firstRead = target.items.join(",");
    });
    disposers.push(disposeTarget);
    attempt.close();
    expect(firstRead).toBe("one,two,three");
    expect(attempt.report().transferred).toBe(1);
    setTarget((draft) => {
      draft.items.push("four");
    });
    flush();
    expect(target.items.join(",")).toBe("one,two,three,four");
  });

  it("reports a changed initial shape and a signal/store primitive switch", async () => {
    const previous = await revision(source(), 0, "1");
    const changed = await revision(source("{ items: string[]; added: number }", "after"), 1, "2");
    const joined = await join(previous, changed);
    const changedOrigin = joined.plan.origins.find((row) => row.declarationSlot === SLOT)!;
    expect(changedOrigin.predecessor).toMatchObject({ kind: "none", reason: "state-incompatible" });
    client = installClientExecution();
    let disposeShapeSource!: () => void;
    createRoot((dispose) => {
      disposeShapeSource = dispose;
      origin(SLOT, coldPlan(previous).origins[0]!.originId, createStore({ items: ["old"] }));
    });
    const shapeAttempt = beginSignalContinuityAttempt({
      store: client,
      plan: joined.plan,
      applicationPlan: joined.applicationPlan,
      rerunSlots: new Set([SLOT]),
    });
    let shapeFirst = "";
    let disposeShapeTarget!: () => void;
    createRoot((dispose) => {
      disposeShapeTarget = dispose;
      const [target] = origin(
        SLOT,
        changedOrigin.originId,
        createStore({ items: [] as string[], added: 0 }),
      );
      shapeFirst = `${target.items.length}:${target.added}`;
    });
    shapeAttempt.close();
    expect(shapeFirst).toBe("0:0");
    expect(shapeAttempt.report().resets.map((row) => row.reason)).toEqual(["state-incompatible"]);
    disposeShapeTarget();
    disposeShapeSource();
    client.dispose();
    client = undefined;

    const signalSource = `import { createSignal } from "solid-js";
export default function App() {
  const [state, setState] = createSignal<{ items: string[] }>({ items: [] });
  return <p>{state().items.length}</p>;
}`;
    const signal = await revision(signalSource, 0, "3");
    const store = await revision(source(), 1, "4");
    const switched = await join(signal, store);
    const switchOrigin = switched.plan.origins.find((row) => row.declarationSlot === SLOT)!;
    expect(switchOrigin.predecessor).toMatchObject({ kind: "none", reason: "state-incompatible" });
    client = installClientExecution();
    let disposeSource!: () => void;
    createRoot((dispose) => {
      disposeSource = dispose;
      origin(SLOT, coldPlan(signal).origins[0]!.originId, createSignal({ items: ["old"] }));
    });
    disposers.push(disposeSource);
    const attempt = beginSignalContinuityAttempt({
      store: client,
      plan: switched.plan,
      applicationPlan: switched.applicationPlan,
      rerunSlots: new Set([SLOT]),
    });
    let firstLength = -1;
    let disposeTarget!: () => void;
    createRoot((dispose) => {
      disposeTarget = dispose;
      const [target] = origin(SLOT, switchOrigin.originId, createStore({ items: [] as string[] }));
      firstLength = target.items.length;
    });
    disposers.push(disposeTarget);
    attempt.close();
    expect(firstLength).toBe(0);
    expect(attempt.report().resets.map((row) => row.reason)).toEqual(["state-incompatible"]);

    const storeToSignal = await join(store, await revision(signalSource, 2, "5"));
    const reverseOrigin = storeToSignal.plan.origins.find((row) => row.declarationSlot === SLOT)!;
    expect(reverseOrigin.predecessor).toMatchObject({ kind: "none", reason: "state-incompatible" });
    disposeTarget();
    disposeSource();
    client.dispose();
    client = installClientExecution();
    let disposeReverseSource!: () => void;
    createRoot((dispose) => {
      disposeReverseSource = dispose;
      origin(
        SLOT,
        store.publication.signalFacts.origins[0]!.originId,
        createStore({ items: ["old"] }),
      );
    });
    disposers.push(disposeReverseSource);
    const reverseAttempt = beginSignalContinuityAttempt({
      store: client,
      plan: storeToSignal.plan,
      applicationPlan: storeToSignal.applicationPlan,
      rerunSlots: new Set([SLOT]),
    });
    let reverseFirst = -1;
    let disposeReverseTarget!: () => void;
    createRoot((dispose) => {
      disposeReverseTarget = dispose;
      const [target] = origin(
        SLOT,
        reverseOrigin.originId,
        createSignal({ items: [] as string[] }),
      );
      reverseFirst = target().items.length;
    });
    disposers.push(disposeReverseTarget);
    reverseAttempt.close();
    expect(reverseFirst).toBe(0);
    expect(reverseAttempt.report().resets.map((row) => row.reason)).toEqual(["state-incompatible"]);
  });

  it("keeps separate stores for two instances of one edited component", async () => {
    const rowSource = (label: string) => `
import { createStore, For } from "solid-js";
function Row() {
  const [state, setState] = createStore<{ items: string[] }>({ items: [] });
  return <p>${label}: {state.items.length}</p>;
}
export default function App() { return <For each={["left", "right"]}>{item => <Row />}</For>; }`;
    const previous = await revision(rowSource("before"), 0, "1");
    const current = await revision(rowSource("after"), 1, "2");
    const joined = await join(previous, current);
    const rowSlot = "app/main.tsx#Row" as SlotId;
    const priorOrigin = coldPlan(previous).origins.find((row) => row.declarationSlot === rowSlot)!;
    const nextOrigin = joined.plan.origins.find((row) => row.declarationSlot === rowSlot)!;
    expect(nextOrigin.predecessor.kind).toBe("preserved");
    const forSite = joined.plan.links.find(
      (row) => row.declarationSlot === SLOT && row.kind === "for",
    )?.site;
    const rowSite = joined.plan.links.find(
      (row) => row.declarationSlot === SLOT && row.kind === "site",
    )?.site;
    expect(forSite).toBeDefined();
    expect(rowSite).toBeDefined();
    client = installClientExecution();
    const make = (key: string, id: string) => {
      let dispose!: () => void;
      let setter!: (fn: (draft: { items: string[] }) => void) => void;
      let state!: { readonly items: readonly string[] };
      let firstRead!: string;
      createRoot((end) => {
        dispose = end;
        installChain(Object.freeze([forItemLink(forSite!, key), rowSite!]));
        [state, setter] = origin(rowSlot, id, createStore({ items: [] as string[] }));
        firstRead = state.items.join(",");
      });
      disposers.push(dispose);
      return { state, setter, firstRead };
    };
    const left = make("left", priorOrigin.originId);
    const right = make("right", priorOrigin.originId);
    left.setter((draft) => {
      draft.items.push("left");
    });
    right.setter((draft) => {
      draft.items.push("right");
    });
    flush();
    const attempt = beginSignalContinuityAttempt({
      store: client,
      plan: joined.plan,
      applicationPlan: joined.applicationPlan,
      rerunSlots: new Set([rowSlot]),
    });
    const nextLeft = make("left", nextOrigin.originId);
    const nextRight = make("right", nextOrigin.originId);
    attempt.close();
    expect(nextLeft.firstRead).toBe("left");
    expect(nextRight.firstRead).toBe("right");
    expect(attempt.report().transferred).toBe(2);
  });

  it("captures a 1,000-row store and reports a store beyond the capture bound", async () => {
    const rowShape = "{ id: number; text: string; done: boolean }";
    const authored = (label: string) => source(`{ items: ${rowShape}[] }`, label);
    const previous = await revision(authored("before"), 0, "1");
    const current = await revision(authored("after"), 1, "2");
    const joined = await join(previous, current);
    const priorId = coldPlan(previous).origins.find(
      (row) => row.declarationSlot === SLOT,
    )!.originId;
    const nextId = joined.plan.origins.find((row) => row.declarationSlot === SLOT)!.originId;
    for (const [size, reason] of [
      [1_000, null],
      [5_000, "capture-budget-exceeded"],
    ] as const) {
      client = installClientExecution();
      let disposeSource!: () => void;
      createRoot((dispose) => {
        disposeSource = dispose;
        origin(
          SLOT,
          priorId,
          createStore({
            items: Array.from({ length: size }, (_, id) => ({
              id,
              text: `Todo ${id}`,
              done: false,
            })),
          }),
        );
      });
      const attempt = beginSignalContinuityAttempt({
        store: client,
        plan: joined.plan,
        applicationPlan: joined.applicationPlan,
        rerunSlots: new Set([SLOT]),
      });
      let firstLength = -1;
      let disposeTarget!: () => void;
      createRoot((dispose) => {
        disposeTarget = dispose;
        const [target] = origin(
          SLOT,
          nextId,
          createStore({ items: [] as Array<{ id: number; text: string; done: boolean }> }),
        );
        firstLength = target.items.length;
      });
      attempt.close();
      expect(firstLength).toBe(reason === null ? size : 0);
      expect(attempt.report().resets.map((row) => row.reason)).toEqual(
        reason === null ? [] : [reason],
      );
      disposeTarget();
      disposeSource();
      client.dispose();
      client = undefined;
    }
  });

  it("preserves one module-level store across a component edit", async () => {
    const moduleSource = (label: string) => `
import { createStore } from "solid-js/store";
const [state, setState] = createStore<{ items: string[] }>({ items: [] });
export function App(props: {}) { return <p>${label}: {state.items.length}</p>; }`;
    const previous = await revision(moduleSource("before"), 0, "1");
    const current = await revision(moduleSource("after"), 1, "2");
    const joined = await join(previous, current);
    const beforeOrigin = coldPlan(previous).origins[0];
    const afterOrigin = joined.plan.origins[0];
    expect(beforeOrigin).toBeDefined();
    expect(afterOrigin?.predecessor.kind).toBe("preserved");
    client = installClientExecution();
    let disposeSource!: () => void;
    let setSource!: (fn: (draft: { items: string[] }) => void) => void;
    createRoot((dispose) => {
      disposeSource = dispose;
      const [, setter] = origin(
        beforeOrigin!.declarationSlot,
        beforeOrigin!.originId,
        createStore({ items: [] as string[] }),
      );
      setSource = setter;
    });
    disposers.push(disposeSource);
    setSource((draft) => {
      draft.items.push("kept");
    });
    flush();
    const attempt = beginSignalContinuityAttempt({
      store: client,
      plan: joined.plan,
      applicationPlan: joined.applicationPlan,
      rerunSlots: new Set([afterOrigin!.declarationSlot]),
    });
    let firstRead = "";
    let disposeTarget!: () => void;
    createRoot((dispose) => {
      disposeTarget = dispose;
      const [target] = origin(
        afterOrigin!.declarationSlot,
        afterOrigin!.originId,
        createStore({ items: [] as string[] }),
      );
      firstRead = target.items.join(",");
    });
    disposers.push(disposeTarget);
    attempt.close();
    expect(firstRead).toBe("kept");
    expect(attempt.report().transferred).toBe(1);
    disposeTarget();
    disposeSource();
    client.dispose();
    client = installClientExecution();
    let coldFirstRead = "";
    let disposeCold!: () => void;
    createRoot((dispose) => {
      disposeCold = dispose;
      const [cold] = origin(
        afterOrigin!.declarationSlot,
        afterOrigin!.originId,
        createStore({ items: [] as string[] }),
      );
      coldFirstRead = cold.items.join(",");
    });
    disposers.push(disposeCold);
    expect(coldFirstRead).toBe("");
  });

  it("does not grant transfer to a helper-created store", async () => {
    const helperSource = (label: string) => `
import { createStore } from "solid-js";
export default function App() {
  function make() { return createStore<{ items: string[] }>({ items: [] }); }
  const [state, setState] = make();
  return <p>${label}: {state.items.length}</p>;
}`;
    const previous = await revision(helperSource("before"), 0, "1");
    const current = await revision(helperSource("after"), 1, "2");
    const joined = await join(previous, current);
    expect(
      current.publication.signalFacts.origins.length +
        current.publication.signalFacts.untagged.length,
    ).toBeGreaterThan(0);
    expect(current.publication.signalFacts.origins.every((row) => !row.transferable)).toBe(true);
    expect(joined.plan.origins.every((row) => !row.transferable)).toBe(true);
    const helperSlot =
      current.publication.signalFacts.origins[0]?.declarationSlot ??
      current.publication.signalFacts.untagged[0]!.declarationSlot;
    client = installClientExecution();
    let disposeSource!: () => void;
    createRoot((dispose) => {
      disposeSource = dispose;
      origin(helperSlot, "o0", createStore({ items: ["old"] }));
    });
    disposers.push(disposeSource);
    const attempt = beginSignalContinuityAttempt({
      store: client,
      plan: joined.plan,
      applicationPlan: joined.applicationPlan,
      rerunSlots: new Set([helperSlot]),
    });
    let firstRead = "";
    let disposeTarget!: () => void;
    createRoot((dispose) => {
      disposeTarget = dispose;
      const [target] = origin(helperSlot, "o0", createStore({ items: [] as string[] }));
      firstRead = target.items.join(",");
    });
    disposers.push(disposeTarget);
    attempt.close();
    expect(firstRead).toBe("");
    expect(attempt.report().transferred).toBe(0);
    expect(attempt.report().totalResets).toBe(1);
  });
});
