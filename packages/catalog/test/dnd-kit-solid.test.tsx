// @vitest-environment jsdom
// The Solid 2 port of @dnd-kit/solid (`src/solid/vendor/dnd-kit-solid`): the provider's effects and
// the preact-to-Solid signal bridge. jsdom has no layout, so drags themselves are Chrome's
// (`kanban-board-browser.test.tsx`).
import type { DragDropManager } from "@dnd-kit/dom";
import { signal } from "@dnd-kit/state";
import { createEffect, createRoot, createSignal, flush, Show } from "solid-js";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";

import {
  DragDropProvider,
  useDeepSignal,
  useDragDropManager,
  useDroppable,
  useSortable,
} from "../src/solid/vendor/dnd-kit-solid";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

let restoreDom: (() => void) | undefined;
beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());

const mounted: Array<{ dispose: () => void }> = [];
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
});

test("useDeepSignal re-runs a Solid reader when a preact signal it read changes, and stops on disposal", async () => {
  const count = signal(0);
  const other = signal("a");
  const target = {
    get count() {
      return count.value;
    },
    get other() {
      return other.value;
    },
  };
  const seen: number[] = [];
  const dispose = createRoot((dispose) => {
    const tracked = useDeepSignal(() => target);
    createEffect(
      () => tracked().count,
      (value) => {
        seen.push(value);
      },
    );
    return dispose;
  });
  flush();
  await tick();
  expect(seen).toEqual([0]);
  count.value = 1;
  flush();
  await tick();
  expect(seen).toEqual([0, 1]);
  // A property no Solid reader touched does not re-run the reader.
  other.value = "b";
  flush();
  await tick();
  expect(seen).toEqual([0, 1]);
  dispose();
  count.value = 2;
  flush();
  await tick();
  expect(seen).toEqual([0, 1]);
});

test("the provider builds one manager, calls the drag callbacks, and destroys the manager on disposal", async () => {
  let manager: DragDropManager | null = null;
  const onDragStart = vi.fn();
  const [plugins, setPlugins] = createSignal<undefined | []>(undefined);
  const Probe = () => {
    manager = useDragDropManager();
    return <span>probe</span>;
  };
  const m = mount(() => (
    <DragDropProvider plugins={plugins()} onDragStart={onDragStart}>
      <Probe />
    </DragDropProvider>
  ));
  mounted.push(m);
  flush();
  await tick();
  expect(manager).not.toBeNull();
  const first = manager!;
  first.monitor.dispatch("dragstart", { operation: first.dragOperation } as never);
  expect(onDragStart).toHaveBeenCalledTimes(1);
  // A changed plugins prop reaches the live manager; it builds no second one.
  const destroy = vi.spyOn(first, "destroy");
  setPlugins([]);
  flush();
  await tick();
  expect(manager).toBe(first);
  expect(destroy).not.toHaveBeenCalled();
  mounted.pop()!.dispose();
  flush();
  expect(destroy).toHaveBeenCalledTimes(1);
  // The listener went with the provider.
  first.monitor.dispatch("dragstart", { operation: first.dragOperation } as never);
  expect(onDragStart).toHaveBeenCalledTimes(1);
});

test("droppables and sortables register while mounted and follow their inputs", async () => {
  let manager: DragDropManager | null = null;
  const [shown, setShown] = createSignal(true);
  const [index, setIndex] = createSignal(0);
  const [group, setGroup] = createSignal("todo");
  let sortable: ReturnType<typeof useSortable> | undefined;
  const Column = () => {
    const droppable = useDroppable({ id: "todo", type: "column", accept: "item" });
    return <section ref={droppable.ref} />;
  };
  const Card = () => {
    sortable = useSortable({
      id: "card",
      get index() {
        return index();
      },
      get group() {
        return group();
      },
      type: "item",
      accept: "item",
    });
    return <button ref={sortable.ref}>card</button>;
  };
  const Probe = () => {
    manager = useDragDropManager();
    return null;
  };
  const m = mount(() => (
    <DragDropProvider>
      <Probe />
      <Show when={shown()}>
        <Column />
        <Card />
      </Show>
    </DragDropProvider>
  ));
  mounted.push(m);
  flush();
  await tick();
  const registry = manager!.registry;
  expect(registry.droppables.has("todo")).toBe(true);
  expect(registry.draggables.has("card")).toBe(true);
  // The card's element is the dnd-kit element, which gains its keyboard handle attributes.
  const card = m.host.querySelector("button")!;
  expect(sortable!.sortable.element).toBe(card);
  // The Accessibility plugin writes them on a later frame.
  await waitUntil(() => card.getAttribute("aria-roledescription") === "draggable");
  setIndex(2);
  setGroup("done");
  flush();
  await tick();
  expect(sortable!.sortable.index).toBe(2);
  expect(sortable!.sortable.group).toBe("done");
  setShown(false);
  flush();
  await tick();
  expect(registry.droppables.has("todo")).toBe(false);
  expect(registry.draggables.has("card")).toBe(false);
});
