// @vitest-environment jsdom
// When Edit on the page may select the picked element (`structure-page-arrival.ts`): the wait for a
// release, its ends, and the node a release replaced. The page, the graph and the inspector are
// stand-ins; the page's observation lists renderings by site.
import type { AuthoredSiteRef, ObservationResolutionV1, RenderedMatchV1 } from "@karst/atlas";
import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { useStructurePageArrival } from "../src/panel/structure-page-arrival";
import { basisOf, selectorOf } from "./projection-fixture";

interface Rendering {
  readonly node: Element;
  readonly site: string;
  readonly uses?: readonly string[];
}
const page = vi.hoisted(() => ({
  image: 1,
  renderings: [] as unknown[],
  listeners: new Set<() => void>(),
}));
const image = (seq: number) =>
  ({ kind: "project", versionId: "b3:v", clientImageId: `b3:${String(seq)}` }) as const;
const ref = (siteId: string): AuthoredSiteRef => ({
  container: {
    kind: "declaration",
    declaration: { scope: "module", modulePath: "src/a.tsx", localName: "A" },
  },
  siteId,
});
const renderings = (): readonly Rendering[] => page.renderings as Rendering[];
vi.mock("@karst/client-runtime/page-observation", () => ({
  installedPageObservation: () => ({
    tracking: true,
    bases: () => [image(page.image)],
    instances: () => [],
    resolve: (node: Node): ObservationResolutionV1 => {
      const found = renderings().find((item) => item.node === node);
      if (found === undefined) return { kind: "unavailable", reason: "unregistered-node" };
      const at = (site: string) =>
        ({ kind: "intrinsic", basis: image(page.image), site: ref(site) }) as const;
      return {
        kind: "exact",
        occurrence: at(found.site),
        instance: null,
        uses: { links: (found.uses ?? []).map(at), end: null },
      };
    },
    matches: (of: { basis: { clientImageId: string }; site: AuthoredSiteRef }) =>
      of.basis.clientImageId !== image(page.image).clientImageId
        ? []
        : renderings()
            .filter((item) => item.site === of.site.siteId)
            .map((item): RenderedMatchV1<Node> => ({ instance: null, roots: [item.node] })),
    subscribe: (listener: () => void) => {
      page.listeners.add(listener);
      return () => page.listeners.delete(listener);
    },
  }),
}));

const servedAt = (seq: number) =>
  ({
    selector: selectorOf(seq),
    versionId: "b3:v",
    clientImageId: image(seq).clientImageId,
    promotionCursor: { epoch: "e", seq },
  }) as never;
const viewAt = (seq: number) => {
  const { acceptedRevisionId, acceptedRecordId } = selectorOf(seq);
  return {
    key: `${acceptedRevisionId}/${acceptedRecordId}`,
    reply: { graph: { basis: basisOf(seq) } },
  } as never;
};
const WAITING = "Waiting for the page to update…";
const AGAIN = "The page changed. Pick the element again.";
const IDLE = { phase: "idle" } as const;
const write = (phase: string, outcome?: string) =>
  ({ phase, outcome, gesture: { request: { basis: basisOf(1) } } }) as never;

let dispose: (() => void) | undefined;
beforeEach(() => {
  vi.useFakeTimers();
  page.image = 1;
  page.renderings = [];
});
afterEach(() => {
  dispose?.();
  expect(page.listeners.size).toBe(0);
  vi.useRealTimers();
  document.body.replaceChildren();
});

/** A button of site `s1` under use `s11`, on a page, graph and status at revision 1. */
function setup() {
  const add = (site: string, uses: readonly string[] = ["s11"]): Element => {
    const node = document.body.appendChild(document.createElement("button"));
    page.renderings.push({ node, site, uses } satisfies Rendering);
    return node;
  };
  const element = add("s1");
  const [view, setView] = createSignal<never>(viewAt(1));
  const [served, setServed] = createSignal<never>(servedAt(1));
  const [visible, setVisible] = createSignal(true);
  const [gesture, setGesture] = createSignal<never>(IDLE as never);
  const [locked, setLocked] = createSignal(false);
  const [savedWrite, setSavedWrite] = createSignal<never>(null as never);
  const [selecting, setSelecting] = createSignal(false);
  const [selection, setSelection] = createSignal({
    selection: { serial: 1 },
    reveal: null,
    rebase: null,
    moved: null,
  } as never);
  const rebase = vi.fn(async (request: { to: unknown; addresses: { ref: AuthoredSiteRef }[] }) => ({
    kind: "served",
    value: {
      basis: request.to,
      outcome: "rebased",
      // Every site id moved on by 20.
      sites: request.addresses.map((address) => ({
        address,
        outcome: outcome.kind,
        next: {
          ...address,
          rosterId: "b3:r2",
          ref: ref(`s${String(Number(address.ref.siteId.slice(1)) + 20)}`),
        },
      })),
    },
  }));
  const outcome = { kind: "preserve" };
  const arrived = vi.fn<(element: Element) => void>();
  const notices: (string | null)[] = [];
  const arrival = createRoot((end) => {
    dispose = end;
    return useStructurePageArrival({
      store: { view, channel: { rebase } } as never,
      page: { visible, served } as never,
      actions: { selection, selecting } as never,
      inspector: {
        gesture,
        savedWrite,
        locked,
        facts: () => ({
          phase: "ready",
          reply: { basis: basisOf(1), element: { address: { rosterId: "b3:r1" } } },
        }),
      } as never,
      arrived,
      notice: (text) => notices.push(text),
    });
  });
  flush();
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 4; turn += 1) {
      flush();
      await Promise.resolve();
      await Promise.resolve();
    }
    flush();
  };
  return {
    element,
    add,
    arrival,
    arrived,
    rebase,
    outcome,
    settle,
    setView,
    setServed,
    setVisible,
    setGesture,
    setLocked,
    setSavedWrite,
    setSelecting,
    setSelection,
    notice: () => notices.at(-1) ?? null,
    /** The page installs revision 2; `replace` removes the nodes it had. */
    install(replace: boolean): void {
      page.image = 2;
      if (!replace) return;
      for (const item of renderings()) item.node.remove();
      page.renderings = [];
    },
    batch(): void {
      for (const listener of [...page.listeners]) listener();
    },
  };
}

test("with nothing on its way the element is selected at once; one the page does not know is too", async () => {
  const tab = setup();
  tab.arrival.begin(tab.element);
  await tab.settle();
  expect(tab.arrived).toHaveBeenCalledExactlyOnceWith(tab.element);
  const other = document.body.appendChild(document.createElement("i"));
  tab.setServed(servedAt(2));
  tab.arrival.begin(other);
  await tab.settle();
  expect(tab.arrived).toHaveBeenLastCalledWith(other);
  expect(tab.notice()).toBeNull();
});

test("a kept node is selected once the write saved, the graph was read and the release is served, in any order", async () => {
  for (const order of ["graph", "served"]) {
    const tab = setup();
    tab.setGesture(write("pending"));
    tab.arrival.begin(tab.element);
    await tab.settle();
    expect(tab.notice()).toBe(WAITING);
    tab.install(false);
    tab.setGesture(write("done", "saved"));
    await tab.settle();
    expect(tab.arrived).not.toHaveBeenCalled();
    if (order === "graph") tab.setView(viewAt(2));
    else tab.setServed(servedAt(2));
    await tab.settle();
    expect(tab.arrived).not.toHaveBeenCalled();
    tab.setView(viewAt(2));
    tab.setServed(servedAt(2));
    await tab.settle();
    expect(tab.arrived).toHaveBeenCalledExactlyOnceWith(tab.element);
    expect(tab.notice()).toBeNull();
    dispose!();
    page.image = 1;
    page.renderings = [];
  }
});

test("after a save the old graph and status agree for a moment; the wait goes on", async () => {
  const tab = setup();
  tab.setGesture(write("done", "saved"));
  tab.setSavedWrite({ basis: basisOf(1) } as never);
  tab.arrival.begin(tab.element);
  await tab.settle();
  expect(tab.arrived).not.toHaveBeenCalled();
  // A refused write moved nothing.
  dispose!();
  page.renderings = [];
  const refused = setup();
  refused.setGesture(write("pending"));
  refused.arrival.begin(refused.element);
  await refused.settle();
  refused.setGesture(write("refused"));
  await refused.settle();
  expect(refused.arrived).toHaveBeenCalledExactlyOnceWith(refused.element);
});

/** Edit asked for at revision 1 with a write out; then revision 2 arrives and replaced the nodes. */
async function replaced(
  tab: ReturnType<typeof setup>,
  render: () => void,
): Promise<ReturnType<typeof setup>> {
  tab.setGesture(write("pending"));
  tab.arrival.begin(tab.element);
  await tab.settle();
  tab.install(true);
  render();
  tab.setGesture(write("done", "saved"));
  tab.setView(viewAt(2));
  tab.setServed(servedAt(2));
  await tab.settle();
  return tab;
}

test("a replaced node is found by its rebased site and uses, once that renders", async () => {
  const tab = setup();
  await replaced(tab, () => undefined);
  expect(tab.rebase).toHaveBeenCalledOnce();
  expect(tab.rebase.mock.calls[0]![0]).toEqual({
    to: basisOf(2),
    addresses: [
      { rosterId: "b3:r1", ref: ref("s1") },
      { rosterId: "b3:r1", ref: ref("s11") },
    ],
  });
  expect(tab.notice()).toBe(WAITING);
  // `s1` now names another element.
  tab.add("s1", ["s31"]);
  const next = tab.add("s21", ["s31"]);
  tab.batch();
  await tab.settle();
  expect(tab.arrived).toHaveBeenCalledExactlyOnceWith(next);
  expect(tab.rebase).toHaveBeenCalledOnce();
});

test("a replaced node that is not proven is never guessed", async () => {
  const cases: readonly ((tab: ReturnType<typeof setup>) => () => void)[] = [
    // Several renderings now.
    (tab) => () => {
      tab.add("s21", ["s31"]);
      tab.add("s21", ["s31"]);
    },
    // One rendering, under another use.
    (tab) => () => void tab.add("s21", ["s32"]),
    // Several renderings when it was picked.
    (tab) => {
      tab.add("s1");
      return () => void tab.add("s21", ["s31"]);
    },
    // The new revision removed the element.
    (tab) => {
      tab.outcome.kind = "remove";
      return () => void tab.add("s21", ["s31"]);
    },
  ];
  for (const make of cases) {
    const tab = setup();
    await replaced(tab, make(tab));
    expect(tab.arrived).not.toHaveBeenCalled();
    expect(tab.notice()).toBe(AGAIN);
    dispose!();
    page.image = 1;
    page.renderings = [];
  }
});

test("a node the application removed without a release is not looked for", async () => {
  const tab = setup();
  tab.setGesture(write("pending"));
  tab.arrival.begin(tab.element);
  await tab.settle();
  tab.element.remove();
  page.renderings = [];
  tab.add("s1");
  tab.setGesture(write("refused"));
  await tab.settle();
  expect(tab.rebase).not.toHaveBeenCalled();
  expect(tab.arrived).not.toHaveBeenCalled();
  expect(tab.notice()).toBe(AGAIN);
});

test("another selection, an agent's turn, another Edit, a cancel and the deadline end the wait", async () => {
  const begin = async (): Promise<ReturnType<typeof setup>> => {
    dispose?.();
    page.renderings = [];
    const tab = setup();
    tab.setServed(servedAt(2));
    tab.arrival.begin(tab.element);
    await tab.settle();
    expect(tab.notice()).toBe(WAITING);
    return tab;
  };
  const back = async (tab: ReturnType<typeof setup>): Promise<void> => {
    tab.setServed(servedAt(1));
    await tab.settle();
  };
  const selected = await begin();
  selected.setSelection({ selection: { serial: 2 }, reveal: null } as never);
  await selected.settle();
  expect(selected.notice()).toBe("Editing stopped: another element was selected.");
  await back(selected);
  expect(selected.arrived).not.toHaveBeenCalled();

  const locked = await begin();
  locked.setLocked(true);
  await locked.settle();
  expect(locked.notice()).toMatch(/An agent is editing/u);
  await back(locked);
  expect(locked.arrived).not.toHaveBeenCalled();

  const second = await begin();
  const other = second.add("s2");
  second.arrival.begin(other);
  await back(second);
  expect(second.arrived).toHaveBeenCalledExactlyOnceWith(other);

  const cancelled = await begin();
  cancelled.arrival.cancel();
  await back(cancelled);
  expect(cancelled.arrived).not.toHaveBeenCalled();
  expect(cancelled.notice()).toBeNull();

  const picking = await begin();
  picking.setSelecting(true);
  await picking.settle();
  expect(picking.notice()).toBeNull();
  await back(picking);
  expect(picking.arrived).not.toHaveBeenCalled();

  // Typing elsewhere meanwhile: selected, but the keys stay where they go.
  const typing = await begin();
  const field = document.body.appendChild(document.createElement("input"));
  field.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await back(typing);
  expect(typing.arrived).toHaveBeenCalledExactlyOnceWith(typing.element, true);

  // Still on the page: the reveal gives its reason. Gone: pick again.
  const late = await begin();
  vi.advanceTimersByTime(10_000);
  await late.settle();
  expect(late.arrived).toHaveBeenCalledExactlyOnceWith(late.element);
  const gone = await begin();
  gone.element.remove();
  vi.advanceTimersByTime(10_000);
  await gone.settle();
  expect(gone.arrived).not.toHaveBeenCalled();
  expect(gone.notice()).toBe(AGAIN);
});
