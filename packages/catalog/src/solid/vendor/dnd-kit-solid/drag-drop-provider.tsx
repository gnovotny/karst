// Solid 2 port of @dnd-kit/solid@0.5.3 (MIT, see LICENSE): core/context/DragDropProvider.tsx and
// core/context/renderer.ts.
//
// Port notes:
// - `splitProps` -> `omit`; `<Context.Provider value>` -> `<Context value>`.
// - renderer.ts: Solid 1 needed a transition counter, `on` and `batch` so the manager could await
//   the host's re-render after a drag callback. Solid 2's `flush(fn)` runs the callback and drains
//   the writes synchronously, so the DOM is current when it returns and `rendering` is resolved.
// - Single-argument effects become split effects (compute tracks, apply does the work and returns
//   its cleanup).
import type { DragDropEventHandlers } from "@dnd-kit/abstract";
import {
  DragDropManager,
  defaultPreset,
  resolveCustomizable,
  type DragDropManagerInput,
  type Draggable,
  type Droppable,
} from "@dnd-kit/dom";
import { isSortable } from "@dnd-kit/dom/sortable";
import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, flush, omit, onCleanup, untrack } from "solid-js";

import { DragDropContext } from "./context";
import { createSaveElementPosition } from "./save-element-position";

export type Events = DragDropEventHandlers<Draggable, Droppable, DragDropManager>;

export interface DragDropProviderProps extends DragDropManagerInput {
  manager?: DragDropManager;
  onBeforeDragStart?: Events["beforedragstart"];
  onCollision?: Events["collision"];
  onDragStart?: Events["dragstart"];
  onDragMove?: Events["dragmove"];
  onDragOver?: Events["dragover"];
  onDragEnd?: Events["dragend"];
  children?: JSX.Element;
}

/** The host renders synchronously inside `flush`, so a drag callback's DOM is ready when it returns. */
const renderer: DragDropManager["renderer"] = {
  get rendering() {
    return Promise.resolve();
  },
};
const trackRendering = (callback: () => void) => flush(callback);

export function DragDropProvider(props: DragDropProviderProps): JSX.Element {
  const { savePosition, restorePosition, clearPosition } = createSaveElementPosition();
  // The manager constructor spreads its input; `children` stays out so the spread does not render it.
  // Deviation: the constructor is untracked, so a changed `plugins` prop reaches the live manager
  // through the effect below instead of building a second, never-destroyed manager.
  const managerProps = omit(props, "children");
  const manager = createMemo(
    () => props.manager ?? untrack(() => new DragDropManager(managerProps)),
  );

  onCleanup(() => {
    if (!props.manager) manager().destroy();
  });

  createEffect(
    () => ({
      manager: manager(),
      plugins: props.plugins,
      sensors: props.sensors,
      modifiers: props.modifiers,
    }),
    (current) => {
      current.manager.renderer = renderer;
      current.manager.plugins = resolveCustomizable(current.plugins, defaultPreset.plugins);
      current.manager.sensors = resolveCustomizable(current.sensors, defaultPreset.sensors);
      current.manager.modifiers = resolveCustomizable(current.modifiers, defaultPreset.modifiers);
    },
  );

  createEffect(manager, (current) => {
    const monitor = current.monitor;
    const disposers = [
      monitor.addEventListener("beforedragstart", (event, manager) => {
        if (isSortable(event.operation.source)) savePosition(event.operation.source);
        const callback = props.onBeforeDragStart;
        if (callback) trackRendering(() => callback(event, manager));
      }),
      monitor.addEventListener("dragstart", (event, manager) => {
        props.onDragStart?.(event, manager);
      }),
      monitor.addEventListener("dragover", (event, manager) => {
        const callback = props.onDragOver;
        if (!callback) return;
        trackRendering(() => callback(event, manager));
        // Update the saved position to match what Solid just rendered.
        const source = event.operation.source;
        if (isSortable(source)) queueMicrotask(() => savePosition(source));
      }),
      monitor.addEventListener("dragmove", (event, manager) => {
        const callback = props.onDragMove;
        if (callback) trackRendering(() => callback(event, manager));
      }),
      monitor.addEventListener("dragend", (event, manager) => {
        if (isSortable(event.operation.source)) restorePosition(event.operation.source.element!);
        const callback = props.onDragEnd;
        if (callback) trackRendering(() => callback(event, manager));
        clearPosition();
      }),
      monitor.addEventListener("collision", (event, manager) => {
        props.onCollision?.(event, manager);
      }),
    ];
    return () => {
      for (const dispose of disposers) dispose();
    };
  });

  // One manager per provider (upstream reads it once too): the context value is not reactive.
  return <DragDropContext value={untrack(manager)}>{props.children}</DragDropContext>;
}
